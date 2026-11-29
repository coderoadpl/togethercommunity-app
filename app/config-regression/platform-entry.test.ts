import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import { API_PATHS } from '#core/contract/index.js';
import { HOSTED_CART_PATH, SERVER_FUNCTION_LIMIT_MS } from '#core/domain/index.js';

const appRoot = join(import.meta.dirname, '..');
const eslintSource = readFileSync(join(appRoot, 'eslint.config.js'), 'utf8');
const require = createRequire(import.meta.url);
const depcruise: {
  forbidden: Array<{ name: string; from: { pathNot?: string } }>;
} = require(join(appRoot, '.dependency-cruiser.cjs'));
const vercel: {
  regions: string[];
  functions: Record<string, { maxDuration: number }>;
  rewrites: Array<{ source: string; destination: string; has?: Array<{ type: string; key: string; value: string }> }>;
  routes?: unknown;
  headers: Array<{
    source: string;
    has?: Array<{ type: string; key: string; value: string }>;
    missing?: Array<{ type: string; key: string; value: string }>;
    headers: Array<{ key: string; value: string }>;
  }>;
} = JSON.parse(readFileSync(join(appRoot, 'vercel.json'), 'utf8'));
const platformResetEntry = readFileSync(join(appRoot, 'api', 'platform-reset.ts'), 'utf8');

describe('Vercel platform entry boundary', () => {
  it('has a dedicated ESLint boundary element', () => {
    expect(eslintSource).toContain("type: 'platform-entry'");
    expect(eslintSource).toContain("pattern: 'apps/server/src/entry.vercel.ts'");
  });

  it('allows only its exact regression-test and function elements to import the platform entry', async () => {
    const eslint = new ESLint({ cwd: appRoot });
    const config: {
      rules: {
        'boundaries/element-types': [number, { rules: Array<{ from: string[]; allow: unknown[] }> }];
      };
    } = await eslint.calculateConfigForFile('apps/server/src/entry.vercel.test.ts');
    const [, options] = config.rules['boundaries/element-types'];
    expect(options.rules.filter(({ allow }) => allow.includes('platform-entry'))).toEqual([
      { from: ['vercel-function'], allow: ['platform-entry'] },
      { from: ['platform-entry-test'], allow: ['platform-entry', 'app-server'] },
    ]);
  }, 30_000);

  it('does not expose a separate platform runtime helper element', () => {
    expect(eslintSource).not.toContain("type: 'platform-runtime'");
    expect(eslintSource).not.toContain("pattern: 'apps/server/src/background-work.ts'");
  });

  it('is the only app path exempted by the vendor containment rule', () => {
    const rule = depcruise.forbidden.find(
      ({ name }) => name === 'vercel-and-neon-only-in-adapters',
    );

    expect(rule?.from.pathNot).toBe('^(adapters|apps/server/src/entry\\.vercel\\.ts$)');
  });

  it('routes the data reset to its own long-running function', () => {
    const rewrites = vercel.rewrites.map(({ source }) => source);

    expect(vercel.rewrites).toContainEqual({
      source: API_PATHS.platformDataReset,
      destination: '/api/platform-reset',
    });
    expect(rewrites.indexOf(API_PATHS.platformDataReset)).toBeLessThan(rewrites.indexOf('/api/(.*)'));
    expect(platformResetEntry).toContain('export const maxDuration = 300;');
    expect(vercel.functions['api/index.ts']?.maxDuration).toBe(60);
  });

  it('gives the server the function limit that request budgets are derived from', () => {
    expect((vercel.functions['api/index.ts']?.maxDuration ?? 0) * 1000).toBe(SERVER_FUNCTION_LIMIT_MS);
  });

  it('sends legacy course links to the function ahead of the static fallbacks', () => {
    const rewrites = vercel.rewrites.map(({ source }) => source);

    expect(vercel.rewrites).toContainEqual({ source: '/courses/(.*)', destination: '/api/index' });
    expect(rewrites.indexOf('/courses/(.*)')).toBeLessThan(rewrites.indexOf('/(.*)'));
    expect(vercel.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/index.html' });
  });

  it('sends /link/ paths to the function before the bot and web fallbacks', () => {
    const rewrites = vercel.rewrites.map(({ source }) => source);

    expect(vercel.rewrites).toContainEqual({ source: '/link/(.*)', destination: '/api/index' });
    expect(rewrites.indexOf('/link/(.*)')).toBeLessThan(rewrites.indexOf('/(.*)'));
    expect(vercel.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/index.html' });
  });

  it('sends crawler metadata files to the function for every user agent', () => {
    const rewrites = vercel.rewrites.map(({ source }) => source);

    expect(vercel.rewrites).toContainEqual({
      source: '/robots.txt',
      destination: '/api/index',
    });
    expect(vercel.rewrites).toContainEqual({
      source: '/sitemap.xml',
      destination: '/api/index',
    });
    expect(rewrites.indexOf('/robots.txt')).toBeLessThan(rewrites.indexOf('/(.*)'));
    expect(rewrites.indexOf('/sitemap.xml')).toBeLessThan(rewrites.indexOf('/(.*)'));
  });

  it('preserves the complete rewrite order and has no route overrides', () => {
    expect(vercel.routes).toBeUndefined();
    expect(vercel.rewrites).toEqual([
      { source: '/api/platform/data-reset', destination: '/api/platform-reset' },
      { source: '/api/(.*)', destination: '/api/index' },
      { source: '/u/(.*)', destination: '/api/index' },
      { source: '/marketing/(.*)', destination: '/api/index' },
      { source: '/legal/(.*)', destination: '/api/index' },
      { source: '/manifest.webmanifest', destination: '/api/index' },
      { source: '/robots.txt', destination: '/api/index' },
      { source: '/sitemap.xml', destination: '/api/index' },
      { source: '/courses/(.*)', destination: '/api/index' },
      { source: '/link/(.*)', destination: '/api/index' },
      { source: '/(.*)', has: [{ type: 'header', key: 'user-agent', value: '.*(facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|TelegramBot|Googlebot|redditbot|Applebot).*' }], destination: '/api/index' },
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }], destination: '/index.html' },
      { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'success|cancelled' }], destination: '/index.html' },
      { source: '/offer/(.*)', destination: '/api/index' },
      { source: '/(.*)', destination: '/index.html' },
    ]);
  });

  describe('static content security policy', () => {
    const geowidget = 'https://geowidget.inpost.pl';
    const baseline = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https:; font-src 'self' data:; img-src 'self' data: https:; frame-src https:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
    const extended = baseline.replace("script-src 'self'", "script-src 'self' https://www.googletagmanager.com/gtag/ https://connect.facebook.net");
    const furgonetkaMap = 'https://furgonetka.pl';
    const checkoutForm = `${baseline
      .replace("script-src 'self'", `script-src 'self' ${geowidget} ${furgonetkaMap} blob:`)
      .replace("style-src 'self' 'unsafe-inline'", `style-src 'self' 'unsafe-inline' ${geowidget} https://fonts.googleapis.com`)
      .replace("font-src 'self' data:", "font-src 'self' data: https://fonts.gstatic.com")}; worker-src 'self' blob:`;
    const securityHeaders = (policy: string) => [
      { key: 'Content-Security-Policy', value: policy },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ];
    const notSuccess = [{ type: 'query', key: 'status', value: 'success' }];
    const queryMatchers = {
      anchored: (pattern: string, actual: string) => new RegExp(`^(?:${pattern})$`, 'u').test(actual),
      unanchored: (pattern: string, actual: string) => new RegExp(pattern, 'u').test(actual),
    };
    type QueryMatcher = (pattern: string, actual: string) => boolean;
    const matchingPolicies = (path: string, matchQuery: QueryMatcher) => {
      const url = new URL(path, 'https://acme.example');
      const present = ({ type, key, value }: { type: string; key: string; value: string }) => {
        expect(type).toBe('query');
        const actual = url.searchParams.get(key);
        return actual !== null && matchQuery(value, actual);
      };
      return vercel.headers
        .filter(({ source, has, missing }) => new RegExp(`^${source}$`, 'u').test(url.pathname)
          && (has ?? []).every(present) && !(missing ?? []).some(present))
        .flatMap(({ headers }) => headers.filter(({ key }) => key === 'Content-Security-Policy').map(({ value }) => value));
    };
    const cartLines = 'lines=00000000-0000-4000-8000-0000000000a1.2~00000000-0000-4000-8000-0000000000a2.1';
    const successDocuments = [
      '/checkout/reference?status=success',
      '/checkout/reference?status=success&session_id=cs_live_one',
      '/checkout/reference?checkout=together&status=success',
      '/offer/workbook?status=success',
      '/offer/workbook?checkout=together&status=success',
      `${HOSTED_CART_PATH}?status=success&purchase_kind=one_time&session_id=cs_live_one`,
      '/checkout/cart?status=success',
    ];
    const formDocuments = [
      '/checkout/reference',
      '/checkout/reference?status=cancelled',
      '/checkout/reference?code=SPRING',
      '/offer/workbook?checkout=together',
      '/offer/workbook?status=cancelled',
      '/offer/workbook?checkout=together&status=cancelled',
      `${HOSTED_CART_PATH}?${cartLines}`,
      `${HOSTED_CART_PATH}?status=cancelled&${cartLines}`,
      HOSTED_CART_PATH,
      '/checkout/cart',
      `/checkout/cart?${cartLines}`,
    ];
    const signedInOrSignInDocuments = [
      '/', '/index.html', '/login', '/login?status=cancelled', '/register', '/my', '/my/products', '/my?status=success',
      '/my?checkout=together', '/panel', '/panel/settings', '/panel/orders?status=cancelled', '/studio?status=success',
    ];

    it('lists every header entry with its exact conditions', () => {
      expect(vercel.headers).toEqual([
        { source: '/assets/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
        { source: '/((?!api/|u/|marketing/|legal/|offer/|checkout/).*)', headers: securityHeaders(baseline) },
        { source: '/checkout/(.*)', missing: notSuccess, headers: securityHeaders(checkoutForm) },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }], missing: notSuccess, headers: securityHeaders(checkoutForm) },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'cancelled' }], missing: notSuccess, headers: securityHeaders(checkoutForm) },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'success' }], headers: securityHeaders(extended) },
        { source: '/checkout/(.*)', has: [{ type: 'query', key: 'status', value: 'success' }], headers: securityHeaders(extended) },
      ]);
    });

    it('lists the parcel locker map origin only in entries that exclude the success document', () => {
      const withOrigin = vercel.headers.filter(({ headers }) => headers.some(({ value }) => value.includes('geowidget.inpost.pl')));
      expect(withOrigin.map(({ source, has }) => ({ source, has }))).toEqual([
        { source: '/checkout/(.*)', has: undefined },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }] },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'cancelled' }] },
      ]);
      for (const entry of withOrigin) {
        expect(entry.missing, entry.source).toEqual(notSuccess);
        expect(entry.headers.find(({ key }) => key === 'Content-Security-Policy')?.value).toBe(checkoutForm);
      }
    });

    it('lists the Furgonetka map origin and blob sources only in the checkout form entries', () => {
      const withFurgonetka = vercel.headers.filter(({ headers }) => headers.some(({ key, value }) =>
        key === 'Content-Security-Policy' && /https:\/\/furgonetka\.pl|(?:script|worker)-src[^;]*blob:/u.test(value)));
      expect(withFurgonetka.map(({ source, has }) => ({ source, has }))).toEqual([
        { source: '/checkout/(.*)', has: undefined },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'checkout', value: 'together' }] },
        { source: '/offer/(.*)', has: [{ type: 'query', key: 'status', value: 'cancelled' }] },
      ]);
      for (const entry of withFurgonetka) expect(entry.missing, entry.source).toEqual(notSuccess);
    });

    it('keeps every directive except the map sources of the checkout form policy equal to the baseline', () => {
      const directives = (policy: string) => new Map(policy.split('; ').map((directive) => {
        const [name = '', ...sources] = directive.split(' ');
        return [name, sources.join(' ')];
      }));
      const form = directives(checkoutForm);
      const base = directives(baseline);
      expect(form.get('connect-src')).toBe("'self' https:");
      expect(form.get('worker-src')).toBe("'self' blob:");
      expect([...form.keys()]).toEqual([...base.keys(), 'worker-src']);
      for (const [name, sources] of base) {
        if (!['script-src', 'style-src', 'font-src'].includes(name)) expect(form.get(name), name).toBe(sources);
      }
    });

    it.each(Object.entries(queryMatchers))('gives every document at most one policy whichever entry wins (%s query matching)', (_label, matchQuery) => {
      for (const path of [...successDocuments, ...formDocuments, ...signedInOrSignInDocuments, '/offer/workbook', '/checkout/reference?status=successful']) {
        expect(new Set(matchingPolicies(path, matchQuery)).size, path).toBeLessThanOrEqual(1);
      }
    });

    it.each(Object.entries(queryMatchers))('never lets the success, sign-in, member or Studio documents match the map origin (%s query matching)', (_label, matchQuery) => {
      for (const path of [...successDocuments, ...signedInOrSignInDocuments, '/offer/workbook']) {
        for (const policy of matchingPolicies(path, matchQuery)) {
          expect(policy, path).not.toContain(geowidget);
          expect(policy, path).not.toContain(furgonetkaMap);
          expect(policy, path).not.toMatch(/blob:/u);
        }
      }
    });

    it('resolves each document class to its policy', () => {
      const effectivePolicy = (path: string) => {
        const policies = matchingPolicies(path, queryMatchers.anchored);
        expect(new Set(policies).size, path).toBeLessThanOrEqual(1);
        return policies[0];
      };
      for (const path of successDocuments) expect(effectivePolicy(path), path).toBe(extended);
      for (const path of [...formDocuments, '/checkout/reference?status=successful']) expect(effectivePolicy(path), path).toBe(checkoutForm);
      for (const path of signedInOrSignInDocuments) expect(effectivePolicy(path), path).toBe(baseline);
      expect(effectivePolicy('/offer/workbook')).toBeUndefined();
    });

    it.each(Object.entries(queryMatchers))('gives the hosted cart documents the policy of the single-product checkout documents (%s query matching)', (_label, matchQuery) => {
      for (const query of ['', 'status=cancelled', 'code=SPRING', 'status=successful', 'status=success', 'status=success&purchase_kind=one_time&session_id=cs_live_one']) {
        const reference = matchingPolicies(`/checkout/reference${query === '' ? '' : `?${query}`}`, matchQuery);
        expect(matchingPolicies(`${HOSTED_CART_PATH}?${cartLines}${query === '' ? '' : `&${query}`}`, matchQuery), query).toEqual(reference);
        expect(matchingPolicies(`/checkout/cart${query === '' ? '' : `?${query}`}`, matchQuery), query).toEqual(reference);
      }
    });

    it('resolves the hosted cart form and success documents to the checkout form and success policies', () => {
      for (const path of [`${HOSTED_CART_PATH}?${cartLines}`, `${HOSTED_CART_PATH}?${cartLines}&status=cancelled`, `${HOSTED_CART_PATH}?${cartLines}&status=successful`, HOSTED_CART_PATH]) {
        expect(matchingPolicies(path, queryMatchers.anchored), path).toEqual([checkoutForm]);
      }
      for (const path of [`${HOSTED_CART_PATH}?status=success`, `${HOSTED_CART_PATH}?${cartLines}&status=success&session_id=cs_live_one`]) {
        expect(matchingPolicies(path, queryMatchers.anchored), path).toEqual([extended]);
      }
    });

    it('routes the hosted cart below a product reference segment so no product id or slug can reach it', () => {
      expect(HOSTED_CART_PATH).toMatch(/^\/checkout\/[^/]+\/[^/]+$/u);
      const main = readFileSync(join(appRoot, 'apps', 'web', 'src', 'main.tsx'), 'utf8');
      const checkoutPaths = [...main.matchAll(/\bpath: ('[^']*'|[A-Z_]+),/gu)]
        .map((match) => match[1])
        .filter((path) => path === 'HOSTED_CART_PATH' || path?.startsWith("'/checkout") === true);
      expect(checkoutPaths).toEqual(['HOSTED_CART_PATH', "'/checkout/$productRef'"]);
    });
  });

  it('keeps API, public pages, static security headers, and Frankfurt routing explicit', () => {
    expect(vercel.regions).toEqual(['fra1']);
    expect(vercel.rewrites).toEqual(
      expect.arrayContaining([
        { source: '/api/(.*)', destination: '/api/index' },
        { source: '/u/(.*)', destination: '/api/index' },
        { source: '/marketing/(.*)', destination: '/api/index' },
        { source: '/legal/(.*)', destination: '/api/index' },
      ]),
    );
    const cspFor = (source: string) => vercel.headers
      .find((entry) => entry.source === source)
      ?.headers.find(({ key }) => key === 'Content-Security-Policy')?.value;
    const spaCsp = cspFor('/((?!api/|u/|marketing/|legal/|offer/|checkout/).*)');
    expect(spaCsp).toContain("default-src 'self'");
    expect(spaCsp).toContain("connect-src 'self' https:;");
  });
});
