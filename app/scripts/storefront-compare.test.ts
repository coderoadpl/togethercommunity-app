import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ANSWER_DEFINITION, runStorefrontCompare, type CompareLimits } from './storefront-compare.js';

type Handler = (response: ServerResponse, request: IncomingMessage) => void;

interface Site {
  origin: string;
  requested: string[];
  agents: Set<string | undefined>;
}

const verdictSchema = z.object({ result: z.string(), detail: z.string() });
const sideSchema = z.object({ outcome: z.string(), statuses: z.array(z.number()), address: z.string() });
const reportSchema = z.object({
  first: z.string(),
  second: z.string(),
  skipped: z.number(),
  rows: z.array(z.object({
    path: z.string(), result: z.string(), first: sideSchema, second: sideSchema, product: verdictSchema, price: verdictSchema,
  })),
});

let servers: Server[] = [];
let directory = '';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'storefront-compare-'));
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));
  servers = [];
  await rm(directory, { recursive: true });
});

const listen = async (listener: RequestListener): Promise<string> => {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No test port');
  return `http://127.0.0.1:${String(address.port)}`;
};

const startSite = async (routes: Record<string, Handler>, fallback: Handler = status(404)): Promise<Site> => {
  const requested: string[] = [];
  const agents = new Set<string | undefined>();
  const origin = await listen((request, response) => {
    const path = request.url ?? '';
    requested.push(path);
    agents.add(request.headers['user-agent']);
    const handler = new Map(Object.entries(routes)).get(path);
    if (typeof handler === 'function') handler(response, request);
    else fallback(response, request);
  });
  return { origin, requested, agents };
};

const status = (code: number, headers: Record<string, string> = {}): Handler => (response) => {
  response.writeHead(code, headers).end();
};
const redirect = (location: string): Handler => status(302, { location });
const page = (html: string, type = 'text/html; charset=utf-8'): Handler => (response) => {
  response.writeHead(200, { 'content-type': type }).end(html);
};
const xml = (body: string): Handler => page(body, 'application/xml');
const urlset = (...locations: string[]): string =>
  `<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locations.map((location) => `<url><loc>${location}</loc></url>`).join('')}</urlset>`;

const structured = (data: unknown): string =>
  `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head></html>`;
const offer = (price: unknown, priceCurrency = 'EUR') => ({ '@type': 'Offer', price, priceCurrency });
const product = (name: string, offers: unknown): Handler =>
  page(structured({ '@context': 'https://schema.org', '@type': 'Product', name, offers }));
const mug = product('Mug', offer('49.50'));

const pathsFile = async (...lines: string[]): Promise<string> => {
  const file = join(directory, 'paths.txt');
  await writeFile(file, lines.join('\n'));
  return file;
};

const run = async (argv: string[], limits: Partial<CompareLimits> = {}) => {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runStorefrontCompare({
    argv, limits, write: (line) => output.push(line), writeError: (line) => errors.push(line),
  });
  return { code, output: output.join('\n'), errors: errors.join('\n') };
};

const compare = async (first: Site, second: Site, paths: string[], limits: Partial<CompareLimits> = {}) => {
  const result = await run(['--first', first.origin, '--second', second.origin, '--paths', await pathsFile(...paths), '--json'], limits);
  return { ...result, report: reportSchema.parse(JSON.parse(result.output)) };
};

const compareOne = async (first: Handler, second: Handler, limits: Partial<CompareLimits> = {}) => {
  const { code, report } = await compare(await startSite({ '/item': first }), await startSite({ '/item': second }), ['/item'], limits);
  const [row] = report.rows;
  if (row === undefined) throw new Error('No row in the report');
  return { code, row };
};

const compareSitemap = async (first: Site, second: Site, limits: Partial<CompareLimits> = {}) =>
  run(['--first', first.origin, '--second', second.origin, '--sitemap', '/map.xml', '--json'], limits);

describe('path list', () => {
  it('reads paths and first-origin addresses from a file and keeps the query', async () => {
    const first = await startSite({ '/a?x=1&y=2': mug, '/b': mug });
    const second = await startSite({ '/a?x=1&y=2': mug, '/b': mug });

    const { code, report } = await compare(first, second, ['# old addresses', '/a?x=1&y=2', '', `${first.origin}/b#top`, '/b']);

    expect(code).toBe(0);
    expect(report.rows.map((row) => [row.path, row.result])).toEqual([['/a?x=1&y=2', 'ok'], ['/b', 'ok']]);
  });

  it('refuses a line that is not a path on the first origin and names the line', async () => {
    const first = await startSite({});
    const second = await startSite({});
    for (const line of ['https://other.example/a', '//other.example/a', 'a']) {
      const result = await run(['--first', first.origin, '--second', second.origin, '--paths', await pathsFile('/a', line)]);
      expect(result.code).toBe(2);
      expect(result.errors).toContain('line 2 of the --paths file is not a path on the first origin');
    }
    expect([...first.requested, ...second.requested]).toEqual([]);
  });

  it('keeps a path that starts with two slashes on both origins', async () => {
    const first = await startSite({ '//other.example/a': mug });
    const second = await startSite({ '//other.example/a': mug });

    const { code } = await compare(first, second, [`${first.origin}//other.example/a`]);

    expect(code).toBe(0);
    expect(second.requested).toContain('//other.example/a');
  });

  it('reads a sitemap with XML entities and skips addresses on another origin', async () => {
    const routes: Record<string, Handler> = { '/a?x=1&y=2': mug, '/b': mug };
    const first = await startSite(routes);
    const second = await startSite(routes);
    routes['/map.xml'] = xml(urlset(`${first.origin}/a?x=1&amp;y=2`, `\n ${first.origin}&#47;b `, 'https://members.example.com/start'));

    const { code, output } = await compareSitemap(first, second);
    const report = reportSchema.parse(JSON.parse(output));

    expect(code).toBe(0);
    expect(report.rows.map((row) => row.path)).toEqual(['/a?x=1&y=2', '/b']);
    expect(report.skipped).toBe(1);
  });

  it('never requests a blob: entry: a path file with one is refused, a sitemap entry is skipped', async () => {
    const routes: Record<string, Handler> = { '/a': mug };
    const first = await startSite(routes);
    const second = await startSite(routes);
    const blob = `blob:${first.origin}/b`;

    const listed = await run(['--first', first.origin, '--second', second.origin, '--paths', await pathsFile('/a', blob)]);
    expect(listed).toMatchObject({ code: 2, errors: expect.stringContaining('line 2 of the --paths file is not a path on the first origin') });
    expect([...first.requested, ...second.requested]).toEqual([]);

    routes['/map.xml'] = xml(urlset(`${first.origin}/a`, blob));
    const { code, output } = await compareSitemap(first, second);
    expect(code).toBe(0);
    expect(reportSchema.parse(JSON.parse(output))).toMatchObject({ skipped: 1, rows: [{ path: '/a' }] });
    expect(first.requested).toEqual(['/map.xml', '/a']);
    expect(second.requested).toHaveLength(2);
  });

  it('ignores image addresses inside a sitemap entry', async () => {
    const routes: Record<string, Handler> = { '/a': mug };
    const first = await startSite(routes);
    const second = await startSite(routes);
    routes['/map.xml'] = xml('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
      + `<url><image:loc>${first.origin}/a.png</image:loc><loc>${first.origin}/a</loc></url></urlset>`);

    expect(reportSchema.parse(JSON.parse((await compareSitemap(first, second)).output)).rows.map((row) => row.path)).toEqual(['/a']);
  });

  it('follows a sitemap index one level deep on the first origin', async () => {
    const routes: Record<string, Handler> = { '/a': mug };
    const first = await startSite(routes);
    const second = await startSite(routes);
    const index = (...locations: string[]) =>
      xml(`<sitemapindex>${locations.map((location) => `<sitemap><loc>${location}</loc></sitemap>`).join('')}</sitemapindex>`);
    routes['/map.xml'] = index(`${first.origin}/products.xml`, 'https://other.example/map.xml');
    routes['/products.xml'] = xml(urlset(`${first.origin}/a`));

    const followed = await compareSitemap(first, second);
    expect(reportSchema.parse(JSON.parse(followed.output))).toMatchObject({ skipped: 1, rows: [{ path: '/a', result: 'ok' }] });

    routes['/products.xml'] = index(`${first.origin}/deeper.xml`);
    expect((await compareSitemap(first, second)).errors).toContain('a sitemap index inside a sitemap index is not supported');

    routes['/map.xml'] = index(`${first.origin}/1.xml`, `${first.origin}/2.xml`);
    const tooMany = await compareSitemap(first, second, { sitemapFiles: 1 });
    expect(tooMany.code).toBe(2);
    expect(tooMany.errors).toContain('names more than 1 files');
  });

  it.each([
    ['an unclosed element', '<urlset><url><loc>https://shop.example.com/a</loc></url>'],
    ['a bare ampersand', '<urlset><url><loc>https://shop.example.com/?a=1&b=2</loc></url></urlset>'],
    ['another document', '<html><body>Shop</body></html>'],
    ['an entry without an address', '<urlset><url></url></urlset>'],
    ['no document', ''],
  ])('refuses a malformed sitemap: %s', async (_, body) => {
    const result = await compareSitemap(await startSite({ '/map.xml': xml(body) }), await startSite({}));
    expect(result.code).toBe(2);
    expect(result.errors).toContain('/map.xml is malformed');
  });

  it('refuses a sitemap without an answer, over the size limit, or over the path limit', async () => {
    const routes: Record<string, Handler> = {};
    const first = await startSite(routes);
    const second = await startSite({});
    expect(await compareSitemap(first, second)).toMatchObject({ code: 2, errors: expect.stringContaining('no answer for the sitemap') });

    routes['/map.xml'] = xml(urlset(`${first.origin}/a`, `${first.origin}/b`));
    expect(await compareSitemap(first, second, { responseBytes: 50 })).toMatchObject({ code: 2, errors: expect.stringContaining('over the size limit') });
    expect(await compareSitemap(first, second, { paths: 1 })).toMatchObject({ code: 2, errors: expect.stringContaining('more than 1 paths') });
    expect(second.requested).toEqual([]);
  });
});

describe('answers', () => {
  it('exits with 1 for a path that answers on the first origin only', async () => {
    const first = await startSite({ '/a': mug, '/gone': mug });
    const second = await startSite({ '/a': mug });

    const { code, report, errors } = await compare(first, second, ['/a', '/gone', '/nowhere']);

    expect(code).toBe(1);
    expect(report.rows.map((row) => [row.path, row.result, row.first.statuses, row.second.statuses])).toEqual([
      ['/a', 'ok', [200], [200]],
      ['/gone', 'NO ANSWER', [200], [404]],
      ['/nowhere', 'not on first', [404], [404]],
    ]);
    expect(errors).toContain('FAIL (3 paths: 1 answer on both, 1 without an answer on the second origin');
  });

  it('follows redirects on the second origin and reports the final address', async () => {
    const first = await startSite({ '/old?utm=1': mug });
    const second = await startSite({ '/old?utm=1': redirect('/p/caf\u00c3\u00a9?utm=1#buy'), '/p/caf%C3%A9?utm=1': mug });

    const { code, report } = await compare(first, second, ['/old?utm=1']);

    expect(code).toBe(0);
    expect(report.rows[0]).toMatchObject({
      result: 'ok', second: { statuses: [302, 200], address: `${second.origin}/p/caf%C3%A9?utm=1` }, product: { result: 'same' },
    });
  });

  it('allows as many redirects as the limit and no more', async () => {
    const chain = { '/item': redirect('/1'), '/1': redirect('/2'), '/2': mug };
    const first = await startSite({ '/item': mug });

    const allowed = await compare(first, await startSite(chain), ['/item'], { redirects: 2 });
    expect(allowed).toMatchObject({ code: 0, report: { rows: [{ second: { statuses: [302, 302, 200] } }] } });

    const second = await startSite(chain);
    const refused = await compare(first, second, ['/item'], { redirects: 1 });
    expect(refused).toMatchObject({ code: 1, report: { rows: [{ result: 'NO ANSWER', second: { outcome: 'too many redirects' } }] } });
    expect(second.requested).not.toContain('/2');
  });

  it('reports a redirect that leaves the second origin and never requests its target', async () => {
    const other = await startSite({ '/item': mug });

    const { code, row } = await compareOne(mug, redirect(`${other.origin}/item`));

    expect(code).toBe(1);
    expect(row).toMatchObject({ result: 'NO ANSWER', second: { outcome: 'left origin', statuses: [302], address: `${other.origin}/item` } });
    expect(other.requested).toEqual([]);
  });

  it('gives no answer for a 3xx status without an address and for a refused connection', async () => {
    expect(await compareOne(mug, status(302))).toMatchObject({ code: 1, row: { second: { outcome: 'status', statuses: [302] } } });
    expect(await compareOne(mug, (response) => { response.destroy(); }))
      .toMatchObject({ code: 1, row: { second: { outcome: 'connection failed', statuses: [] } } });
  });

  it.each([
    ['before the status', () => undefined],
    ['in the middle of the page', (response: ServerResponse) => { response.writeHead(200, { 'content-type': 'text/html' }).write('<html>'); }],
  ])('gives no answer when the time runs out %s', async (_, stall) => {
    expect(await compareOne(mug, stall, { timeoutMs: 150 })).toMatchObject({ code: 1, row: { second: { outcome: 'timed out' } } });
  });

  it('gives no answer when the second origin returns its page for made-up addresses', async () => {
    const shell: Handler = (response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<html><script nonce="${String(Math.random())}"></script></html>`);
    };
    const first = await startSite({ '/': mug, '/gone': mug, '/a': mug });
    const second = await startSite({ '/a': mug }, shell);

    const { code, report } = await compare(first, second, ['/', '/gone', '/a']);

    expect(code).toBe(1);
    expect(report.rows.map((row) => [row.path, row.result, row.second.outcome])).toEqual([
      ['/', 'ok', 'answer'], ['/gone', 'NO ANSWER', 'made-up address page'], ['/a', 'ok', 'answer'],
    ]);
  });

  it('exempts only the requested path / from the made-up address rule', async () => {
    const first = await startSite({ '/': mug, '/moved': mug, '/?item=1': mug });
    const second = await startSite({ '/moved': redirect('/') }, page('<title>Shop</title>'));

    const { code, report } = await compare(first, second, ['/', '/moved', '/?item=1']);

    expect(code).toBe(1);
    expect(report.rows.map((row) => [row.path, row.result, row.second.outcome])).toEqual([
      ['/', 'ok', 'answer'], ['/moved', 'NO ANSWER', 'made-up address page'], ['/?item=1', 'NO ANSWER', 'made-up address page'],
    ]);
  });

  const failsOnce = (failure: Handler): Handler => {
    let failed = false;
    return (response, request) => {
      (failed ? mug : failure)(response, request);
      failed = true;
    };
  };

  it.each([
    ['503', failsOnce(status(503)), {}],
    ['429', failsOnce(status(429)), {}],
    ['connection failed', failsOnce((response) => { response.destroy(); }), {}],
    ['timed out', failsOnce(() => undefined), { timeoutMs: 150 }],
    ['response over the size limit', failsOnce(page('x'.repeat(500))), { responseBytes: 400 }],
  ])('exits with 2 when the request for a made-up address fails: %s', async (reason, fallback, limits) => {
    const first = await startSite({ '/gone': mug });
    const second = await startSite({}, fallback);

    const result = await run(['--first', first.origin, '--second', second.origin, '--paths', await pathsFile('/gone')], limits);

    expect(result).toMatchObject({ code: 2, output: '' });
    expect(result.errors).toContain(`the request for a made-up address on ${second.origin} failed (${reason})`);
    expect(second.requested).toHaveLength(1);
  });

  it('compares without the made-up address rule when the second origin answers 404 there', async () => {
    const same = { '/a': mug, '/b': mug };
    const { code, errors } = await compare(await startSite(same), await startSite(same, status(404)), ['/a', '/b']);
    expect(code).toBe(0);
    expect(errors).toContain('PASS (2 paths: 2 answer on both');
  });

  it('exits with 1 when one path has no answer on the second origin and another failed on the first', async () => {
    const first = await startSite({ '/gone': mug, '/busy': status(503) });
    const { code, report } = await compare(first, await startSite({ '/busy': mug }), ['/gone', '/busy']);
    expect(code).toBe(1);
    expect(report.rows.map((row) => row.result)).toEqual(['NO ANSWER', 'first failed']);
  });

  it.each([429, 503])('exits with 2 when the first origin fails with %i', async (code) => {
    expect(await compareOne(status(code), mug)).toMatchObject({ code: 2, row: { result: 'first failed' } });
  });

  it('exits with 2 when one of several paths failed on the first origin', async () => {
    const first = await startSite({ '/a': mug, '/busy': status(503) });
    const { code, report } = await compare(first, await startSite({ '/a': mug, '/busy': mug }), ['/a', '/busy']);
    expect(code).toBe(2);
    expect(report.rows.map((row) => row.result)).toEqual(['ok', 'first failed']);
  });

  it('exits with 2 when no path answers on the first origin', async () => {
    expect(await compareOne(status(404), mug)).toMatchObject({ code: 2, row: { result: 'not on first' } });
  });

  it('keeps the status of an oversized page and does not compare it', async () => {
    expect(await compareOne(mug, product('Mug'.repeat(200), offer('49.50')), { responseBytes: 400 })).toMatchObject({
      code: 0,
      row: { result: 'ok', second: { statuses: [200] }, product: { result: 'could not compare', detail: 'second page states no product (response over the size limit)' } },
    });
  });
});

describe('product and price', () => {
  const verdicts = async (first: Handler, second: Handler) => {
    const { code, row } = await compareOne(first, second);
    expect(code).toBe(0);
    return [row.product, row.price];
  };

  it('finds the same product and price in structured data of different shapes', async () => {
    const shapes: Handler[] = [
      product(' Mug\n', offer(49.5)),
      product('Mug', { '@type': 'AggregateOffer', lowPrice: '49.50', priceCurrency: 'eur' }),
      product('Mug', [offer('60'), offer('49.5')]),
      product('Mug', { '@type': 'Offer', priceSpecification: [
        { price: '70.00', priceCurrency: 'EUR', priceType: 'https://schema.org/ListPrice' }, { price: '49.50', priceCurrency: 'EUR' },
      ] }),
      page(structured({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['Product', 'Thing'], name: 'Mug', offers: offer('49.50') }] })),
      page(structured([{ '@type': 'WebPage', mainEntity: { '@type': 'https://schema.org/Product', name: 'Mug', offers: offer('49.50') } }])),
    ];
    for (const shape of shapes) {
      expect(await verdicts(mug, shape)).toEqual([
        { result: 'same', detail: 'structured data: Mug' }, { result: 'same', detail: 'structured data: 49.50 EUR' },
      ]);
    }
  });

  it('reports a different product and a different price separately', async () => {
    expect(await verdicts(mug, product('Cup', offer('49.50')))).toEqual([
      { result: 'differs', detail: 'structured data: Mug / Cup' }, { result: 'same', detail: 'structured data: 49.50 EUR' },
    ]);
    expect(await verdicts(mug, product('Mug', offer('49.05')))).toMatchObject([
      { result: 'same' }, { result: 'differs', detail: 'structured data: 49.50 EUR / 49.05 EUR' },
    ]);
    expect(await verdicts(mug, product('Mug', offer('49.50', 'PLN')))).toMatchObject([{ result: 'same' }, { result: 'differs' }]);
  });

  it('uses the head tags of a page without structured data', async () => {
    const head = '<meta property="og:site_name" content="Example Shop"><meta property="og:title" content="Mug \u00b7 Example Shop">';
    expect(await verdicts(mug, page(head))).toEqual([
      { result: 'same', detail: 'structured data / head tags: Mug' },
      { result: 'could not compare', detail: 'second page states no price' },
    ]);
    const priced = `${head}<meta property="product:price:amount" content="49.5"><meta property="product:price:currency" content="EUR">`;
    expect((await verdicts(page(priced), page(priced)))[1]).toEqual({ result: 'same', detail: 'head tags: 49.50 EUR' });
  });

  it('says that it could not compare a page that states nothing usable', async () => {
    expect(await verdicts(mug, page('<h1>Mug</h1><p>49.50 EUR</p>'))).toMatchObject([
      { result: 'could not compare', detail: 'second page states no product' }, { result: 'could not compare' },
    ]);
    expect(await verdicts(mug, page('<script type="application/ld+json">{"@type":"Product",</script>'))).toMatchObject([
      { result: 'could not compare', detail: 'second page states no product (malformed structured data)' }, { result: 'could not compare' },
    ]);
    expect(await verdicts(mug, page(structured([{ '@type': 'Product', name: 'Mug', offers: offer('49.50') }, { '@type': 'Product', name: 'Cup', offers: offer('49.50') }])))).toMatchObject([
      { result: 'could not compare', detail: 'second page states no product (structured data names several products)' }, { result: 'could not compare' },
    ]);
    expect(await verdicts(mug, product('Mug', offer('49,50')))).toMatchObject([{ result: 'same' }, { result: 'could not compare' }]);
    expect(await verdicts(mug, product('Mug', [offer('49.50', 'EUR'), offer('60', 'PLN')]))).toMatchObject([
      { result: 'same' }, { result: 'could not compare', detail: expect.stringContaining('second page states no price') },
    ]);
    expect(await verdicts(mug, page('{}', 'application/json'))).toMatchObject([
      { detail: 'second page states no product (not an HTML page)' }, { result: 'could not compare' },
    ]);
  });
});

describe('arguments and output', () => {
  it.each([
    ['--first', 'http://shop.example.com', 'https://main.example.com'],
    ['--second', 'https://shop.example.com', 'http://main.example.com'],
    ['--second', 'https://shop.example.com', 'https://main.example.com/shop'],
    ['--second', 'https://shop.example.com', 'ftp://main.example.com'],
  ])('refuses an unusable %s origin: %s %s', async (option, first, second) => {
    const result = await run(['--first', first, '--second', second, '--paths', await pathsFile('/a')]);
    expect(result.code).toBe(2);
    expect(result.errors).toContain(`${option} must be an https origin without a path, or http on a loopback host`);
  });

  it.each([
    [['--first', 'https://a.example', '--second', 'https://b.example'], 'give exactly one of'],
    [['--first', 'https://a.example', '--second', 'https://b.example', '--paths', 'p', '--sitemap', '/s'], 'give exactly one of'],
    [['--first', 'https://a.example', '--second', 'https://a.example', '--paths', 'p'], 'are the same origin'],
    [['--first', 'https://a.example', '--second', 'https://b.example', '--paths', '/missing/file'], 'given to --paths cannot be read'],
    [['--first', 'https://a.example', '--second', 'https://b.example', '--sitemap', 'https://b.example/s'], '--sitemap must be a path on the first origin'],
    [['--first', 'https://a.example', '--second', 'https://b.example', '--saved', 'p'], 'leave --first out'],
    [['--unknown'], 'unknown option'],
  ])('refuses %j', async (argv, message) => {
    const result = await run(argv);
    expect(result.code).toBe(2);
    expect(result.errors).toContain(message);
  });

  it('compares against a saved report without requesting the first origin again', async () => {
    const first = await startSite({ '/a': mug, '/gone': mug });
    const before = await compare(first, await startSite({ '/a': mug, '/gone': mug }), ['/a', '/gone']);
    const saved = join(directory, 'before.json');
    await writeFile(saved, before.output);
    first.requested.length = 0;
    const after = await startSite({ '/a': product('Mug', offer('50')) });

    const result = await run(['--saved', saved, '--second', after.origin, '--json']);

    expect(result.code).toBe(1);
    expect(reportSchema.parse(JSON.parse(result.output))).toMatchObject({
      first: first.origin,
      rows: [{ path: '/a', result: 'ok', price: { result: 'differs' } }, { path: '/gone', result: 'NO ANSWER' }],
    });
    expect(first.requested).toEqual([]);

    await writeFile(saved, '{"rows":[]}');
    expect(await run(['--saved', saved, '--second', after.origin])).toMatchObject({ code: 2, errors: expect.stringContaining('is not a --json report') });
  });

  it('refuses a saved report over the path limit or with a path this script would not write', async () => {
    const site = await startSite({ '/a': mug, '/b': mug });
    const second = await startSite({ '/a': mug, '/b': mug });
    const { output } = await compare(site, second, ['/a', '/b']);
    const saved = join(directory, 'before.json');
    const runSaved = async (content: string, limits: Partial<CompareLimits> = {}) => {
      await writeFile(saved, content);
      second.requested.length = 0;
      return run(['--saved', saved, '--second', second.origin], limits);
    };

    expect(await runSaved(output)).toMatchObject({ code: 0 });
    expect(await runSaved(output, { paths: 1 })).toMatchObject({ code: 2, errors: expect.stringContaining('more than 1 paths') });
    expect(second.requested).toEqual([]);

    const refused = await runSaved(output.replace('"path": "/a"', '"path": "/a\\u001b[31m"'));
    expect(refused).toMatchObject({ code: 2, output: '', errors: expect.stringContaining('is not a --json report') });
    expect(refused.errors).not.toContain('\u001b');
    expect(second.requested).toEqual([]);
  });

  it('prints a table without control characters from a page', async () => {
    const first = await startSite({ '/a': product('Mug\u001b[31m\u0007\u202e\nnext', offer('49.50')) });
    const second = await startSite({ '/a': mug });

    const { code, output } = await run(['--first', first.origin, '--second', second.origin, '--paths', await pathsFile('/a')]);
    const [header, row, summary] = output.split('\n');

    expect(code).toBe(0);
    expect(header).toMatch(/^RESULT +PATH +FIRST +SECOND +FINAL ADDRESS ON SECOND +PRODUCT +PRICE$/u);
    expect(row).toContain('differs (structured data: Mug[31m next / Mug)');
    expect(summary).toMatch(/^storefront:compare: PASS \(1 paths: 1 answer on both/u);
  });

  it('sends a plain client name and runs a fixed number of paths at a time', async () => {
    let open = 0;
    let most = 0;
    const slow: Handler = (response) => {
      open += 1;
      most = Math.max(most, open);
      setTimeout(() => {
        open -= 1;
        response.writeHead(200).end();
      }, 20);
    };
    const paths = Array.from({ length: 12 }, (_, index) => `/${String(index)}`);
    const first = await startSite(Object.fromEntries(paths.map((path) => [path, slow])));

    const { report } = await compare(first, await startSite({}), paths, { parallelPaths: 3 });

    expect(report.rows.map((row) => row.path)).toEqual(paths);
    expect(most).toBe(3);
    expect([...first.agents]).toEqual(['storefront-compare']);
  });

  it('explains an answer in the help text exactly as the documentation does', async () => {
    const help = await run(['--help']);
    expect(help.code).toBe(0);
    expect(help.output).toContain(ANSWER_DEFINITION);
    expect(await readFile(new URL('../docs/shop.md', import.meta.url), 'utf8')).toContain(`\`\`\`text\n${ANSWER_DEFINITION}\n\`\`\``);
  });
});
