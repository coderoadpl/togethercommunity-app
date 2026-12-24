import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { DOMParser, onErrorStopParsing, type Element as XmlElement } from '@xmldom/xmldom';
import { z } from 'zod';

import { secureApiBaseUrl } from '#core/domain/network.js';

import { cleanText, factsNotRead, pageFactsSchema, readPageFacts, type PageFact } from './storefront-compare-page.js';

export const COMPARE_LIMITS = {
  redirects: 5,
  timeoutMs: 20_000,
  responseBytes: 2 * 1024 * 1024,
  paths: 5_000,
  sitemapFiles: 50,
  parallelPaths: 4,
};

export type CompareLimits = typeof COMPARE_LIMITS;

export const ANSWER_DEFINITION = `A path ANSWERS on an origin when the request, after at most ${String(COMPARE_LIMITS.redirects)} redirects that all
stay on that origin, ends with a status from 200 to 299 within ${String(COMPARE_LIMITS.timeoutMs / 1000)} seconds per request.

A path has NO ANSWER on an origin when:
- the last status is anything else (4xx, 5xx, or 3xx without a usable address);
- a redirect leaves the origin (its target is reported and never requested);
- there are more than ${String(COMPARE_LIMITS.redirects)} redirects;
- the connection fails, or a request takes longer than ${String(COMPARE_LIMITS.timeoutMs / 1000)} seconds;
- on the second origin only: the page is the one that origin also returns for a
  made-up address, so its 2xx status says nothing about the path. Only the
  requested path / is exempt; a path that is redirected to / is not.

Exit status:
0  every path that answers on the first origin answers on the second
1  at least one path answers on the first origin and has no answer on the second
2  the comparison is incomplete: wrong arguments, an unusable path list, a failed
   request for the made-up address on the second origin (connection, time-out,
   429, 5xx or a page over the size limit), no path that answers on the first
   origin, or a path whose first request failed there (connection, time-out, 429
   or 5xx)
When one path calls for 1 and another for 2, the status is 1. Wrong arguments, an
unusable path list and a failed made-up address request end the run with 2 before
any path is compared.
A different product or price does not change the exit status.

Limits: ${String(COMPARE_LIMITS.responseBytes / 1024 / 1024)} MiB read per response (a larger page keeps its status and is not
compared), ${String(COMPARE_LIMITS.paths)} paths per run, ${String(COMPARE_LIMITS.sitemapFiles)} sitemap files, ${String(COMPARE_LIMITS.parallelPaths)} paths at a time.`;

const USAGE = `usage: pnpm --silent run storefront:compare -- --first <origin> --second <origin> (--paths <file> | --sitemap <path>) [--json]
       pnpm --silent run storefront:compare -- --saved <report.json> --second <origin> [--json]`;

const HELP = `${USAGE}

--first    the origin that answers today, for example https://shop.example.com
--second   the origin to check against it
--paths    a file with one path or first-origin address per line; # starts a comment line
--sitemap  the path of a sitemap or sitemap index on the first origin
--saved    a --json report of an earlier run; its first origin and paths are used instead of new requests
--json     print the report as JSON

An origin is https://host[:port]; http is accepted only for a loopback host.

${ANSWER_DEFINITION}`;

class UnusableInput extends Error {}

const outcomeSchema = z.enum(['answer', 'status', 'left origin', 'too many redirects', 'connection failed', 'timed out', 'made-up address page']);

const sideSchema = z.object({
  outcome: outcomeSchema,
  statuses: z.array(z.number().int()),
  address: z.string().transform(cleanText),
  facts: pageFactsSchema,
});

type Side = z.infer<typeof sideSchema>;

const savedReportSchema = z.object({
  format: z.literal('storefront-compare/1'),
  first: z.string(),
  rows: z.array(z.object({ path: z.string().startsWith('/'), first: sideSchema })).min(1),
});

interface Verdict {
  result: 'same' | 'differs' | 'could not compare';
  detail: string;
}

interface Row {
  path: string;
  result: 'ok' | 'NO ANSWER' | 'not on first' | 'first failed';
  first: Side;
  second: Side;
  product: Verdict;
  price: Verdict;
}

interface Reply {
  outcome: Side['outcome'];
  statuses: number[];
  address: string;
  html: boolean;
  body: string | null;
}

interface Client {
  fetchImpl: typeof fetch;
  limits: CompareLimits;
}

const readBody = async (response: Response, maxBytes: number): Promise<string | null> => {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const redirectTarget = (response: Response, current: string): URL | null => {
  const header = response.headers.get('location');
  if (header === null || !REDIRECT_STATUSES.has(response.status)) return null;
  const location = Buffer.from(header, 'latin1').toString('utf8');
  if (!URL.canParse(location, current)) return null;
  const target = new URL(location, current);
  target.hash = '';
  return target;
};

const requestPath = async ({ fetchImpl, limits }: Client, origin: string, path: string): Promise<Reply> => {
  const statuses: number[] = [];
  let address = new URL(`${origin}${path}`).href;
  const ended = (outcome: Side['outcome'], rest: { html: boolean; body: string | null } = { html: false, body: null }): Reply =>
    ({ outcome, statuses, address, ...rest });
  for (;;) {
    const signal = AbortSignal.timeout(limits.timeoutMs);
    try {
      const response = await fetchImpl(address, {
        redirect: 'manual',
        signal,
        headers: { accept: 'text/html,application/xml;q=0.9,*/*;q=0.8', 'user-agent': 'storefront-compare' },
      });
      statuses.push(response.status);
      const target = redirectTarget(response, address);
      if (target === null && response.ok) {
        const html = /\bx?html\b/iu.test(response.headers.get('content-type') ?? '');
        return ended('answer', { html, body: await readBody(response, limits.responseBytes) });
      }
      await response.body?.cancel();
      if (target === null) return ended('status');
      if (statuses.length > limits.redirects) return ended('too many redirects');
      address = target.href;
      if (target.origin !== origin) return ended('left origin');
    } catch {
      return ended(signal.aborted ? 'timed out' : 'connection failed');
    }
  }
};

const pageFingerprint = (body: string): string =>
  createHash('sha256').update(body.replace(/\snonce="[^"]*"/gu, '')).digest('hex');

const statusCell = ({ outcome, statuses }: Pick<Side, 'outcome' | 'statuses'>): string => {
  const codes = statuses.map(String).join(' > ');
  if (outcome === 'answer' || outcome === 'status') return codes;
  return codes === '' ? outcome : `${codes} (${outcome})`;
};

const requestFailed = ({ outcome, statuses }: Pick<Side, 'outcome' | 'statuses'>): boolean => {
  const last = statuses.at(-1) ?? 0;
  return outcome === 'timed out' || outcome === 'connection failed' || (outcome === 'status' && (last === 429 || last >= 500));
};

const madeUpAddressFingerprint = async (client: Client, origin: string): Promise<string | null> => {
  const reply = await requestPath(client, origin, `/${randomUUID()}`);
  const failedWith = (reason: string) => new UnusableInput(`the request for a made-up address on ${origin} failed (${reason}); no path was compared`);
  if (requestFailed(reply)) throw failedWith(statusCell(reply));
  if (reply.outcome !== 'answer') return null;
  if (reply.body === null) throw failedWith('response over the size limit');
  return pageFingerprint(reply.body);
};

const isMadeUpAddressPage = (path: string, reply: Reply, fingerprint: string | null): boolean =>
  path !== '/' && fingerprint !== null && reply.outcome === 'answer' && reply.body !== null && pageFingerprint(reply.body) === fingerprint;

const factsOf = (reply: Reply): Side['facts'] => {
  if (reply.outcome !== 'answer') return factsNotRead('no answer');
  if (reply.body === null) return factsNotRead('response over the size limit');
  return reply.html ? readPageFacts(reply.body) : factsNotRead('not an HTML page');
};

const sideOf = (path: string, reply: Reply, fingerprint: string | null): Side => ({
  outcome: isMadeUpAddressPage(path, reply, fingerprint) ? 'made-up address page' : reply.outcome,
  statuses: reply.statuses,
  address: cleanText(reply.address),
  facts: factsOf(reply),
});

const missingFactDetail = (label: string, side: Side, name: string): string =>
  `${label} page states no ${name}${side.facts.note === null ? '' : ` (${side.facts.note})`}`;

const compareFact = (name: 'product' | 'price', first: Side, second: Side): Verdict => {
  if (first.outcome !== 'answer' || second.outcome !== 'answer') return { result: 'could not compare', detail: 'no answer to compare' };
  const left: PageFact | null = first.facts[name];
  const right: PageFact | null = second.facts[name];
  if (left === null || right === null) {
    const missing = [
      ...(left === null ? [missingFactDetail('first', first, name)] : []),
      ...(right === null ? [missingFactDetail('second', second, name)] : []),
    ];
    return { result: 'could not compare', detail: missing.join(', ') };
  }
  const source = left.source === right.source ? left.source : `${left.source} / ${right.source}`;
  return left.value === right.value
    ? { result: 'same', detail: `${source}: ${left.value}` }
    : { result: 'differs', detail: `${source}: ${left.value} / ${right.value}` };
};

const rowResult = (first: Side, second: Side): Row['result'] => {
  if (requestFailed(first)) return 'first failed';
  if (first.outcome !== 'answer') return 'not on first';
  return second.outcome === 'answer' ? 'ok' : 'NO ANSWER';
};

const rowOf = (path: string, first: Side, second: Side): Row => ({
  path,
  result: rowResult(first, second),
  first,
  second,
  product: compareFact('product', first, second),
  price: compareFact('price', first, second),
});

const mapInParallel = async <Item, Result>(
  items: readonly Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> => {
  const results: Result[] = [];
  const queue = items.entries();
  await Promise.all(Array.from({ length: limit }, async () => {
    for (const [index, item] of queue) results[index] = await work(item);
  }));
  return results;
};

const pathOnOrigin = (entry: string, origin: string): string | null => {
  const absolute = entry.startsWith('/') && !entry.startsWith('//') ? `${origin}${entry}` : entry;
  if (!URL.canParse(absolute)) return null;
  const url = new URL(absolute);
  const isWebAddress = url.protocol === 'https:' || url.protocol === 'http:';
  return isWebAddress && url.origin === origin ? `${url.pathname}${url.search}` : null;
};

const withinPathLimit = (paths: ReadonlySet<string>, limits: CompareLimits): string[] => {
  if (paths.size === 0) throw new UnusableInput('the path list is empty');
  if (paths.size > limits.paths) {
    throw new UnusableInput(`the list holds more than ${String(limits.paths)} paths; split it into files for --paths`);
  }
  return [...paths];
};

const readInputFile = async (file: string, option: string): Promise<string> => {
  try {
    return await readFile(file, 'utf8');
  } catch {
    throw new UnusableInput(`the file given to ${option} cannot be read`);
  }
};

const pathsFromFile = async (file: string, origin: string, limits: CompareLimits): Promise<string[]> => {
  const lines = (await readInputFile(file, '--paths')).split('\n').map((line) => line.trim());
  const paths = new Set<string>();
  for (const [index, line] of lines.entries()) {
    if (line === '' || line.startsWith('#')) continue;
    const path = pathOnOrigin(line, origin);
    if (path === null) throw new UnusableInput(`line ${String(index + 1)} of the --paths file is not a path on the first origin`);
    paths.add(path);
  }
  return withinPathLimit(paths, limits);
};

interface Sitemap {
  kind: 'urlset' | 'sitemapindex';
  locations: string[];
}

const childElements = (parent: XmlElement, name: string): XmlElement[] => Array.from(parent.childNodes)
  .filter((node): node is XmlElement => node.nodeType === 1)
  .filter((element) => element.localName === name && element.namespaceURI === parent.namespaceURI);

const parseSitemap = (xml: string): Sitemap | null => {
  try {
    const root = new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'text/xml').documentElement;
    const kind = root?.localName;
    if (root === null || root === undefined || (kind !== 'urlset' && kind !== 'sitemapindex')) return null;
    const locations = childElements(root, kind === 'urlset' ? 'url' : 'sitemap')
      .map((entry) => childElements(entry, 'loc')[0]?.textContent?.trim() ?? '');
    return locations.every((location) => URL.canParse(location)) ? { kind, locations } : null;
  } catch {
    return null;
  }
};

const fetchSitemap = async (client: Client, origin: string, path: string): Promise<Sitemap> => {
  const reply = await requestPath(client, origin, path);
  if (reply.outcome !== 'answer') throw new UnusableInput(`no answer for the sitemap ${origin}${path}`);
  if (reply.body === null) throw new UnusableInput(`the sitemap ${origin}${path} is over the size limit`);
  const sitemap = parseSitemap(reply.body);
  if (sitemap === null) throw new UnusableInput(`the sitemap ${origin}${path} is malformed`);
  return sitemap;
};

const pathsFromSitemap = async (client: Client, origin: string, sitemapPath: string): Promise<{ paths: string[]; skipped: number }> => {
  const start = pathOnOrigin(sitemapPath, origin);
  if (start === null) throw new UnusableInput('--sitemap must be a path on the first origin');
  const paths = new Set<string>();
  let skipped = 0;
  const onOrigin = (locations: readonly string[]): string[] => {
    const own = locations.map((location) => pathOnOrigin(location, origin)).filter((path) => path !== null);
    skipped += locations.length - own.length;
    return own;
  };
  const top = await fetchSitemap(client, origin, start);
  const files = top.kind === 'sitemapindex' ? onOrigin(top.locations) : [];
  if (files.length > client.limits.sitemapFiles) {
    throw new UnusableInput(`the sitemap index names more than ${String(client.limits.sitemapFiles)} files`);
  }
  if (top.kind === 'urlset') onOrigin(top.locations).forEach((path) => paths.add(path));
  for (const file of files) {
    const sitemap = await fetchSitemap(client, origin, file);
    if (sitemap.kind === 'sitemapindex') throw new UnusableInput('a sitemap index inside a sitemap index is not supported');
    onOrigin(sitemap.locations).forEach((path) => paths.add(path));
  }
  return { paths: withinPathLimit(paths, client.limits), skipped };
};

interface Baseline {
  origin: string;
  skipped: number;
  entries: { path: string; side: () => Promise<Side> }[];
}

const parseOrigin = (raw: string | undefined): string | null => {
  const base = raw === undefined ? null : secureApiBaseUrl(raw);
  return base !== null && base === new URL(base).origin ? base : null;
};

const savedBaseline = async (file: string, limits: CompareLimits): Promise<Baseline> => {
  const source = await readInputFile(file, '--saved');
  const unusable = new UnusableInput('the file given to --saved is not a --json report of this script');
  let content: unknown;
  try {
    content = JSON.parse(source);
  } catch {
    throw unusable;
  }
  const report = savedReportSchema.safeParse(content);
  const origin = report.success ? parseOrigin(report.data.first) : null;
  if (!report.success || origin === null) throw unusable;
  if (report.data.rows.some(({ path }) => pathOnOrigin(`${origin}${path}`, origin) !== path)) throw unusable;
  withinPathLimit(new Set(report.data.rows.map((row) => row.path)), limits);
  return {
    origin,
    skipped: 0,
    entries: report.data.rows.map(({ path, first }) => ({ path, side: () => Promise.resolve(first) })),
  };
};

type Options =
  | { mode: 'help' }
  | { mode: 'compare'; second: string; json: boolean; baseline: (client: Client) => Promise<Baseline> };

const parseArguments = (argv: readonly string[]) => {
  try {
    return parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        first: { type: 'string' },
        second: { type: 'string' },
        paths: { type: 'string' },
        sitemap: { type: 'string' },
        saved: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }).values;
  } catch {
    throw new UnusableInput('unknown option, or an option without its value');
  }
};

const ORIGIN_RULE = 'must be an https origin without a path, or http on a loopback host';

const parseOptions = (argv: readonly string[]): Options => {
  const { first: rawFirst, second: rawSecond, paths, sitemap, saved, json, help } = parseArguments(argv);
  if (help) return { mode: 'help' };
  if ([paths, sitemap, saved].filter((source) => source !== undefined).length !== 1) {
    throw new UnusableInput('give exactly one of --paths, --sitemap and --saved');
  }
  const second = parseOrigin(rawSecond);
  if (second === null) throw new UnusableInput(`--second ${ORIGIN_RULE}`);
  if (saved !== undefined) {
    if (rawFirst !== undefined) throw new UnusableInput('--saved already names the first origin; leave --first out');
    return { mode: 'compare', second, json, baseline: ({ limits }) => savedBaseline(saved, limits) };
  }
  const first = parseOrigin(rawFirst);
  if (first === null) throw new UnusableInput(`--first ${ORIGIN_RULE}`);
  if (first === second) throw new UnusableInput('--first and --second are the same origin');
  return {
    mode: 'compare',
    second,
    json,
    baseline: async (client) => {
      const list = sitemap === undefined
        ? { paths: await pathsFromFile(paths ?? '', first, client.limits), skipped: 0 }
        : await pathsFromSitemap(client, first, sitemap);
      return {
        origin: first,
        skipped: list.skipped,
        entries: list.paths.map((path) => ({ path, side: async () => sideOf(path, await requestPath(client, first, path), null) })),
      };
    },
  };
};

const verdictCell = (verdict: Verdict): string => `${verdict.result} (${verdict.detail})`;

const formatTable = (rows: readonly Row[]): string[] => {
  const cells = [
    ['RESULT', 'PATH', 'FIRST', 'SECOND', 'FINAL ADDRESS ON SECOND', 'PRODUCT', 'PRICE'],
    ...rows.map((row) => [
      row.result, row.path, statusCell(row.first), statusCell(row.second), row.second.address, verdictCell(row.product), verdictCell(row.price),
    ]),
  ];
  const widths = (cells[0] ?? []).map((_, column) => Math.max(...cells.map((line) => line[column]?.length ?? 0)));
  return cells.map((line) => line.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd());
};

const exitStatus = (rows: readonly Row[]): 0 | 1 | 2 => {
  if (rows.some((row) => row.result === 'NO ANSWER')) return 1;
  return rows.some((row) => row.result === 'first failed') || !rows.some((row) => row.result === 'ok') ? 2 : 0;
};

const formatSummary = (rows: readonly Row[], skipped: number): string => {
  const withResult = (result: Row['result']): string => String(rows.filter((row) => row.result === result).length);
  const answered = rows.filter((row) => row.result === 'ok');
  const withVerdict = (verdict: Verdict['result']): string =>
    String(answered.filter((row) => row.product.result === verdict || row.price.result === verdict).length);
  const label = { 0: 'PASS', 1: 'FAIL', 2: 'INCOMPLETE' }[exitStatus(rows)];
  return `storefront:compare: ${label} (${String(rows.length)} paths: ${withResult('ok')} answer on both, `
    + `${withResult('NO ANSWER')} without an answer on the second origin, ${withResult('not on first')} without an answer on the first, `
    + `${withResult('first failed')} failed on the first; product or price: ${withVerdict('differs')} differ, `
    + `${withVerdict('could not compare')} could not be compared; ${String(skipped)} sitemap entries on another origin skipped)`;
};

export const runStorefrontCompare = async (input: {
  argv: readonly string[];
  write: (line: string) => void;
  writeError: (line: string) => void;
  fetchImpl?: typeof fetch;
  limits?: Partial<CompareLimits>;
}): Promise<number> => {
  const client: Client = { fetchImpl: input.fetchImpl ?? fetch, limits: { ...COMPARE_LIMITS, ...input.limits } };
  try {
    const options = parseOptions(input.argv);
    if (options.mode === 'help') {
      input.write(HELP);
      return 0;
    }
    const { second, json } = options;
    const { origin: first, skipped, entries } = await options.baseline(client);
    const fingerprint = await madeUpAddressFingerprint(client, second);
    const rows = await mapInParallel(entries, client.limits.parallelPaths, async ({ path, side }) =>
      rowOf(path, await side(), sideOf(path, await requestPath(client, second, path), fingerprint)));
    if (json) input.write(JSON.stringify({ format: 'storefront-compare/1', first, second, skipped, rows }, null, 2));
    else input.write(formatTable(rows).join('\n'));
    (json ? input.writeError : input.write)(formatSummary(rows, skipped));
    return exitStatus(rows);
  } catch (error) {
    if (!(error instanceof UnusableInput)) throw error;
    input.writeError(USAGE);
    input.writeError(`storefront:compare: ${error.message}`);
    return 2;
  }
};

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  process.exitCode = await runStorefrontCompare({
    argv: process.argv.slice(2),
    write: (line) => { process.stdout.write(`${line}\n`); },
    writeError: (line) => { process.stderr.write(`${line}\n`); },
  });
}
