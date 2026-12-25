import { readFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';

import { describe, expect, it } from 'vitest';

import { generateCaddyRoutes } from '../scripts/generate-caddy-routes.js';
import {
  baseline,
  cartPolicyComparisons,
  checkoutForm,
  extended,
  formDocuments,
  hostedCartFormDocuments,
  hostedCartSuccessDocuments,
  nearSuccessDocument,
  securityHeaders,
  signedInOrSignInDocuments,
  successDocuments,
} from './document-security-fixtures.js';

const evaluateMatcher = (expression: string, request: URL, userAgent: string): boolean => {
  let rest = expression;
  const take = (token: string): boolean => {
    rest = rest.trimStart();
    if (!rest.startsWith(token)) return false;
    rest = rest.slice(token.length);
    return true;
  };
  const invalid = () => new Error(`Unsupported Caddy matcher syntax near ${JSON.stringify(rest)} in ${expression}`);
  const atom = (): boolean => {
    if (take('!')) return !atom();
    if (take('(')) {
      const result = disjunction();
      if (!take(')')) throw invalid();
      return result;
    }
    const match = /^\{(path|query\.[a-zA-Z0-9_-]+|header\.user-agent)\}\.matches\(r'([^'\r\n]*)'\)/u.exec(rest);
    const [, placeholder, pattern] = match ?? [];
    if (match === null || placeholder === undefined || pattern === undefined || /\(\?(?!:)|\\[1-9k]/u.test(pattern)) throw invalid();
    rest = rest.slice(match[0].length);
    const value = placeholder === 'path' ? decodeURIComponent(request.pathname)
      : placeholder === 'header.user-agent' ? userAgent
        : request.searchParams.get(placeholder.slice('query.'.length)) ?? '';
    return new RegExp(pattern, 'u').test(value);
  };
  const conjunction = (): boolean => {
    let result = atom();
    while (take('&&')) {
      const right = atom();
      result = result && right;
    }
    return result;
  };
  const disjunction = (): boolean => {
    let result = conjunction();
    while (take('||')) {
      const right = conjunction();
      result = result || right;
    }
    return result;
  };
  const result = disjunction();
  if (rest !== '') throw invalid();
  return result;
};

type HeaderField = { header: string; value: string; operation: '>' | '?' };
type Directive = { matcher: string } & (
  (HeaderField & { statuses: string[] | undefined }) | { destination: string }
);

const matchesStatus = (statuses: string[], status: number): boolean =>
  statuses.some((expected) => expected === String(status) || expected === `${Math.floor(status / 100)}xx`);

const parseRoutes = (output: string) => {
  const expressions = new Map<string, string>();
  const directives: Directive[] = [];
  let headerBlock: { matcher: string; statuses: string[] | undefined; fields: HeaderField[] } | undefined;
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (headerBlock !== undefined) {
      const { matcher, statuses, fields } = headerBlock;
      if (line === '}') {
        directives.push(...fields.map((field) => ({ matcher, statuses, ...field })));
        headerBlock = undefined;
        continue;
      }
      const [, statusList] = /^match status ((?:[1-5](?:xx|\d\d) ?)+)$/u.exec(line) ?? [];
      if (statusList !== undefined && statuses === undefined) {
        headerBlock.statuses = statusList.split(' ');
        continue;
      }
      const [, operation, header, value] = /^([>?])([a-zA-Z0-9-]+) "([^"\\]*)"$/u.exec(line) ?? [];
      if ((operation !== '>' && operation !== '?') || header === undefined || value === undefined) {
        throw new Error(`Unsupported Caddy response header: ${line}`);
      }
      if (operation === '?' && fields.some((other) => other.operation === '?')) {
        throw new Error(`Caddy header block with more than one set-if-absent field: ${matcher}`);
      }
      fields.push({ operation, header, value });
      continue;
    }
    const [, name, expression] = /^@(\w+) expression `([^`]+)`$/u.exec(line) ?? [];
    if (name !== undefined && expression !== undefined && !expressions.has(name)) {
      expressions.set(name, expression);
      continue;
    }
    const [, header] = /^header @(\w+) \{$/u.exec(line) ?? [];
    if (header !== undefined) {
      headerBlock = { matcher: header, statuses: undefined, fields: [] };
      continue;
    }
    const [, matcher, destination] = /^rewrite @(\w+) (\/[^\s]+)$/u.exec(line) ?? [];
    if (matcher !== undefined && destination !== undefined) {
      directives.push({ matcher, destination });
      continue;
    }
    throw new Error(`Unsupported Caddy directive: ${line}`);
  }
  if (headerBlock !== undefined) throw new Error(`Unclosed Caddy header block: ${headerBlock.matcher}`);
  for (const { matcher } of directives) {
    if (!expressions.has(matcher)) throw new Error(`Unknown Caddy matcher: ${matcher}`);
  }
  return { expressions, directives };
};

const deployment: unknown = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const routes = parseRoutes(generateCaddyRoutes(deployment));
const routeRequest = (document: string, upstreamHeaders?: HeadersInit, userAgent = '', status = 200) => {
  const request = new URL(document, 'https://acme.example');
  const matched = new Set([...routes.expressions].filter(([, expression]) => evaluateMatcher(expression, request, userAgent)).map(([name]) => name));
  const headers = new Headers(upstreamHeaders);
  let rewrite: string | undefined;
  const headerOwners = new Map<string, string>();
  for (const directive of routes.directives) {
    if (!matched.has(directive.matcher)) continue;
    if ('destination' in directive) {
      rewrite ??= directive.destination;
      continue;
    }
    if (directive.statuses !== undefined && !matchesStatus(directive.statuses, status)) continue;
    const owner = headerOwners.get(directive.header);
    if (owner !== undefined && owner !== directive.matcher) {
      throw new Error(`${document} matches two Caddy header blocks for ${directive.header}: ${owner}, ${directive.matcher}`);
    }
    headerOwners.set(directive.header, directive.matcher);
    if (directive.operation === '>' || !headers.has(directive.header)) headers.set(directive.header, directive.value);
  }
  return { headers, rewrite };
};

const expectedHeaders = (policy: string) => Object.fromEntries(securityHeaders(policy).map(({ key, value }) => [key.toLowerCase(), value]));
const upstreamPolicy = "default-src 'none'; script-src 'nonce-upstream'; form-action 'self'";
const upstreamSecurity = {
  'content-security-policy': upstreamPolicy,
  'x-content-type-options': 'upstream-nosniff',
  'referrer-policy': 'no-referrer',
};

const documentCases = [...new Map([
  ...[...successDocuments, ...hostedCartSuccessDocuments].map((path) => [path, extended] as const),
  ...[...formDocuments, ...hostedCartFormDocuments, nearSuccessDocument].map((path) => [path, checkoutForm] as const),
  ...signedInOrSignInDocuments.map((path) => [path, baseline] as const),
  ...cartPolicyComparisons.flatMap(({ reference, carts, policy }) => [reference, ...carts].map((path) => [path, policy] as const)),
])].map(([path, policy]) => ({ path, policy }));

describe('generated Caddy routes', () => {
  it.each(documentCases)('serves $path with the expected security headers and rewrite', ({ path, policy }) => {
    const browserOffer = path.startsWith('/offer/');
    const expectedRewrite = browserOffer ? '/index.html' : undefined;
    const response = routeRequest(path);
    expect(response.rewrite).toBe(expectedRewrite);
    expect(Object.fromEntries(response.headers)).toEqual(expectedHeaders(policy));

    const withUpstream = routeRequest(path, upstreamSecurity);
    expect(withUpstream.rewrite).toBe(expectedRewrite);
    expect(Object.fromEntries(withUpstream.headers)).toEqual(expectedHeaders(browserOffer ? policy : upstreamPolicy));
  });

  it.each([
    '/api/health?status=success', '/u/handle?checkout=together', '/marketing/form', '/legal/terms',
    '/offer/workbook', '/offer/workbook?status=successful', '/offer/workbook?checkout=togetherish',
  ])('does not apply static headers or SPA rewrites to %s', (path) => {
    const response = routeRequest(path);
    expect(response.rewrite).toBeUndefined();
    expect(Object.fromEntries(response.headers)).toEqual({});
  });

  it.each(['/', '/shop', '/shop/missing', '/p', '/p/old-product', '/cart', '/cart/missing', '/brand.css'])('leaves %s on the Node upstream without a SPA rewrite and preserves its security policy', (path) => {
    const response = routeRequest(path, { 'Content-Security-Policy': upstreamPolicy, 'Cache-Control': 'no-store' });
    expect(response.rewrite).toBeUndefined();
    expect(response.headers.get('Content-Security-Policy')).toBe(upstreamPolicy);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each(['/', '/shop', '/p/workbook', '/cart', '/checkout/reference', '/checkout/reference?status=success'])(
    'adds the default policy on %s to a 200 without one, but not to a 304', (path) => {
      const { 'content-security-policy': defaultPolicy, ...otherHeaders } = Object.fromEntries(routeRequest(path).headers);
      expect(defaultPolicy).toMatch(/^default-src 'self'; /u);

      expect(Object.fromEntries(routeRequest(path, undefined, '', 304).headers)).toEqual(otherHeaders);
      const withUpstream = routeRequest(path, { 'Content-Security-Policy': upstreamPolicy }, '', 304);
      expect(Object.fromEntries(withUpstream.headers)).toEqual({ ...otherHeaders, 'content-security-policy': upstreamPolicy });
    },
  );

  it.each(Array.from({ length: 400 }, (_, offset) => 200 + offset).filter((status) => status !== 304 && STATUS_CODES[status] !== undefined))(
    'adds the default policy to a %i without one', (status) => {
      expect(Object.fromEntries(routeRequest('/', undefined, '', status).headers)).toEqual(expectedHeaders(baseline));
    },
  );

  it.each([
    ['/api/public/assets/product-cover/00000000-0000-4000-8000-000000000001.png', 'cross-origin'],
    ['/api/health', 'same-origin'],
    ['/api/public/offer', 'same-origin'],
  ])('preserves the upstream resource policy on %s', (path, policy) => {
    const response = routeRequest(path, { 'Cross-Origin-Resource-Policy': policy });

    expect(response.rewrite).toBeUndefined();
    expect(Object.fromEntries(response.headers)).toEqual({ 'cross-origin-resource-policy': policy });
    expect(Object.fromEntries(routeRequest(path).headers)).toEqual({});
  });

  it('sets the immutable asset cache policy only when the upstream has no cache policy', () => {
    const path = '/assets/main-123.js';
    const response = routeRequest(path);
    expect(response.rewrite).toBeUndefined();
    expect(Object.fromEntries(response.headers)).toEqual({
      ...expectedHeaders(baseline),
      'cache-control': 'public, max-age=31536000, immutable',
    });
    const withUpstream = routeRequest(path, { 'Cache-Control': 'no-store' });
    expect(withUpstream.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each(['checkout=together', 'status=success', 'status=cancelled', 'checkout=together&status=success'])(
    'gives the crawler route precedence over the SPA rewrite for %s and keeps its upstream policy', (query) => {
      const response = routeRequest(`/offer/workbook?${query}`, upstreamSecurity, 'Mozilla/5.0 (compatible; Googlebot/2.1)');
      expect(response.rewrite).toBeUndefined();
      expect(Object.fromEntries(response.headers)).toEqual(expectedHeaders(upstreamPolicy));
    },
  );

  it.each([
    "{path}.matches(r'^/$') || unknown()",
    "{path}.matches(r'^/offer/$') && {method}.matches(r'GET')",
    "({path}.matches(r'^/$')",
    "{path}.matches(r'^/$') {header.user-agent}.matches(r'bot')",
    "{path}.matches(r'^/((?!api/).*)$')",
    "{path}.matches(r'^/(?<=a)b$')",
    "{path}.matches(r'^/(a)\\1$')",
  ])('rejects unsupported matcher syntax even on an unevaluated branch: %s', (expression) => {
    expect(() => evaluateMatcher(expression, new URL('https://acme.example/'), '')).toThrow('Unsupported Caddy matcher syntax');
  });
});

const fallback = { source: '/(.*)', destination: '/index.html' };
const minimalDeployment = {
  $schema: 'https://example.com/vercel.json',
  buildCommand: '',
  outputDirectory: '',
  regions: [],
  functions: {},
  crons: [],
  headers: [],
  rewrites: [fallback],
};

describe('Caddy generator validation', () => {
  it.each([
    {
      input: { redirects: [{ source: '/old', destination: '/new' }] },
      message: 'Production edge redirects must be implemented before adding Vercel redirects',
    },
    {
      input: { rewrites: [fallback, { source: '/api/(.*)', destination: '/api/index' }] },
      message: 'The Node static fallback must be the last Vercel rewrite',
    },
    {
      input: { rewrites: [{ source: '/custom', destination: '/index.html' }, fallback] },
      message: 'Unsupported Vercel rewrite: /custom -> /index.html',
    },
    {
      input: { headers: [
        { source: '/offer/(.*)', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] },
        { source: '/offer/workbook', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      ] },
      message: 'Overlapping Vercel header rules must set the same headers',
    },
    {
      input: { headers: [{ source: '/offer/:slug', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] }] },
      message: 'Unsupported Vercel route source: /offer/:slug',
    },
  ])('rejects an invalid deployment: $message', ({ input, message }) => {
    expect(() => generateCaddyRoutes({ ...minimalDeployment, ...input })).toThrow(new Error(message));
  });
});
