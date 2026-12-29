import { readFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';

import { describe, expect, it } from 'vitest';

import { generateCaddyRoutes } from '../scripts/generate-caddy-routes.js';
import { caddyEdge, evaluateMatcher } from './caddy-edge-emulator.js';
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

const deployment: unknown = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const routeRequest = caddyEdge(generateCaddyRoutes(deployment));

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
  it('lists no Stripe origin in the generated edge file', () => {
    const edge = readFileSync(new URL('../../deploy/k8s/base/edge/caddy/vercel-routes.caddy', import.meta.url), 'utf8');
    expect(edge).not.toContain('stripe.com');
    expect(generateCaddyRoutes(deployment)).not.toContain('stripe.com');
  });

  it.each(documentCases)('serves $path from the Node upstream at its own path with the expected security headers', ({ path, policy }) => {
    const response = routeRequest(path);
    expect(response.rewrite).toBeUndefined();
    expect(Object.fromEntries(response.headers)).toEqual(expectedHeaders(policy));

    const withUpstream = routeRequest(path, upstreamSecurity);
    expect(withUpstream.rewrite).toBeUndefined();
    expect(Object.fromEntries(withUpstream.headers)).toEqual(expectedHeaders(upstreamPolicy));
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
    'leaves a crawler request with %s on the Node upstream and keeps its upstream policy', (query) => {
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

const togetherCheckout = { type: 'query', key: 'checkout', value: 'together' };
const checkoutReturn = { type: 'query', key: 'status', value: 'success|cancelled' };
const unknownQuery = { type: 'query', key: 'foo', value: 'bar' };
const refusedOfferConditions = [
  { name: 'an unknown offer status', has: [{ ...checkoutReturn, value: 'pending' }] },
  { name: 'an unknown offer query key', has: [unknownQuery] },
  { name: 'both supported offer queries in one rule', has: [togetherCheckout, checkoutReturn] },
  { name: 'a supported and an unknown offer query', has: [togetherCheckout, unknownQuery] },
  { name: 'an offer header condition', has: [{ type: 'header', key: 'user-agent', value: '.*(Googlebot).*' }] },
  { name: 'an offer rule with a missing condition', has: [togetherCheckout], missing: [checkoutReturn] },
];

describe('Caddy generator validation', () => {
  it.each([
    {
      name: 'a redirect',
      input: { redirects: [{ source: '/old', destination: '/new' }] },
      message: 'Production edge redirects must be implemented before adding Vercel redirects',
    },
    {
      name: 'a fallback that is not last',
      input: { rewrites: [fallback, { source: '/api/(.*)', destination: '/api/index' }] },
      message: 'The Node static fallback must be the last Vercel rewrite',
    },
    {
      name: 'another path to the web app',
      input: { rewrites: [{ source: '/custom', destination: '/index.html' }, fallback] },
      message: 'Unsupported Vercel rewrite: /custom -> /index.html',
    },
    {
      name: 'another conditional path to the web app',
      input: { rewrites: [{ source: '/checkout/(.*)', has: [{ type: 'query', key: 'status', value: 'success' }], destination: '/index.html' }, fallback] },
      message: 'Unsupported Vercel rewrite: /checkout/(.*) -> /index.html',
    },
    {
      name: 'an unconditional offer rewrite',
      input: { rewrites: [{ source: '/offer/(.*)', destination: '/index.html' }, fallback] },
      message: 'Unsupported Vercel rewrite: /offer/(.*) -> /index.html',
    },
    {
      name: 'overlapping rules with other headers',
      input: { headers: [
        { source: '/offer/(.*)', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] },
        { source: '/offer/workbook', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }] },
      ] },
      message: 'Overlapping Vercel header rules must set the same headers',
    },
    {
      name: 'an unsupported route source',
      input: { headers: [{ source: '/offer/:slug', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] }] },
      message: 'Unsupported Vercel route source: /offer/:slug',
    },
    ...refusedOfferConditions.map(({ name, ...conditions }) => ({
      name,
      input: { rewrites: [{ source: '/offer/(.*)', ...conditions, destination: '/index.html' }, fallback] },
      message: 'Unsupported Vercel rewrite: /offer/(.*) -> /index.html',
    })),
  ])('rejects $name', ({ input, message }) => {
    expect(() => generateCaddyRoutes({ ...minimalDeployment, ...input })).toThrow(new Error(message));
  });
});
