import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

const pathPattern = /^\/[a-zA-Z0-9._/-]*$/u;
const wildcardPath = /^(?<prefix>\/[a-zA-Z0-9_/-]*)\(\.\*\)$/u;
const excludedPrefixes = /^\/\(\(\?!(?<prefixes>[a-zA-Z0-9_/-]+(?:\|[a-zA-Z0-9_/-]+)*)\)\.\*\)$/u;

const condition = z.discriminatedUnion('type', [
  z.object({ type: z.literal('header'), key: z.literal('user-agent'), value: z.string().regex(/^\.\*\([a-zA-Z0-9]+(?:\|[a-zA-Z0-9]+)*\)\.\*$/u) }).strict(),
  z.object({ type: z.literal('query'), key: z.string().regex(/^[a-zA-Z0-9_-]+$/u), value: z.string().regex(/^[a-zA-Z0-9_-]+(?:\|[a-zA-Z0-9_-]+)*$/u) }).strict(),
]);
const matcher = z.object({
  source: z.string(),
  has: z.array(condition).default([]),
  missing: z.array(condition).default([]),
});
const deployment = z.object({
  $schema: z.string(),
  buildCommand: z.string(),
  outputDirectory: z.string(),
  regions: z.array(z.string()),
  functions: z.unknown(),
  crons: z.unknown(),
  headers: z.array(matcher.extend({
    headers: z.array(z.object({ key: z.string().regex(/^[a-zA-Z0-9-]+$/u), value: z.string().regex(/^[^\r\n`{}\\"]+$/u) }).strict()),
  }).strict()),
  rewrites: z.array(matcher.extend({ destination: z.string() }).strict()),
  redirects: z.array(z.unknown()).default([]),
}).strict();

type Matcher = z.output<typeof matcher>;
type Rewrite = z.output<typeof deployment>['rewrites'][number];

const parenthesize = (value: string): string => `(${value})`;
const not = (value: string): string => `!(${value})`;
const and = (first: string, ...rest: string[]): string =>
  rest.length === 0 ? first : [first, ...rest].map(parenthesize).join(' && ');
const matches = (placeholder: string, pattern: string): string => `{${placeholder}}.matches(r'${pattern}')`;

const prefixOf = (source: string): string | undefined => wildcardPath.exec(source)?.groups?.['prefix'];
const matchPath = (source: string): string => {
  if (pathPattern.test(source)) return matches('path', `^${source.replaceAll('.', '\\.')}$`);
  if (prefixOf(source) !== undefined) return matches('path', `^${source}$`);
  const exclusions = excludedPrefixes.exec(source)?.groups?.['prefixes'];
  if (exclusions !== undefined) return and(matches('path', '^/.*$'), `!${matches('path', `^/(?:${exclusions})`)}`);
  throw new Error(`Unsupported Vercel route source: ${source}`);
};

const matchCondition = ({ type, key, value }: z.output<typeof condition>): string =>
  matches(`${type}.${key}`, `^(?:${value})$`);
const matchRule = ({ source, has, missing }: Matcher): string =>
  and(matchPath(source), ...has.map(matchCondition), ...missing.map((item) => not(matchCondition(item))));

const pathsOverlap = (left: Matcher, right: Matcher): boolean => {
  const leftPrefix = prefixOf(left.source) ?? (pathPattern.test(left.source) ? left.source : undefined);
  const rightPrefix = prefixOf(right.source) ?? (pathPattern.test(right.source) ? right.source : undefined);
  return leftPrefix === undefined || rightPrefix === undefined
    || leftPrefix.startsWith(rightPrefix) || rightPrefix.startsWith(leftPrefix);
};

const isUnconditional = ({ has, missing }: Matcher): boolean => has.length === 0 && missing.length === 0;
const isCrawlerRewrite = (rule: Rewrite): boolean =>
  rule.destination === '/api/index' && rule.source === '/(.*)' && rule.missing.length === 0
  && rule.has.length === 1 && rule.has[0]?.type === 'header';

const isNodeRewrite = (rule: Rewrite): boolean => {
  if (isCrawlerRewrite(rule)) return true;
  if (!isUnconditional(rule)) return false;
  if (rule.destination === '/api/index') return rule.source !== '/(.*)' && (pathPattern.test(rule.source) || prefixOf(rule.source) !== undefined);
  return (rule.source === '/api/platform/data-reset' && rule.destination === '/api/platform-reset')
    || (rule.source === '/(.*)' && rule.destination === '/index.html');
};

// A browser stores the headers of a 304 over those of its cached copy, so a default policy there would replace the
// copy's own policy and block its nonced scripts. Caddy cannot negate a response status, hence the list.
const everyFinalStatusExceptNotModified = 'match status 2xx 300 301 302 303 305 306 307 308 4xx 5xx';

const emitMatcher = (name: string, expression: string): string => `@${name} expression \`${expression}\``;
const headerKeys = (headers: readonly { key: string }[]): string[] => headers.map(({ key }) => key.toLowerCase());
const headersConflict = (left: readonly string[], right: readonly string[]): boolean => {
  const shared = left.filter((key) => right.includes(key));
  if (shared.length === 0) return false;
  if (shared.length !== left.length || shared.length !== right.length) {
    throw new Error('Overlapping Vercel header rules must set the same headers');
  }
  return true;
};

export const generateCaddyRoutes = (source: unknown): string => {
  const { headers, rewrites, redirects } = deployment.parse(source);
  if (redirects.length !== 0) throw new Error('Production edge redirects must be implemented before adding Vercel redirects');
  const fallback = rewrites.at(-1);
  if (fallback?.source !== '/(.*)' || fallback.destination !== '/index.html' || !isUnconditional(fallback)) {
    throw new Error('The Node static fallback must be the last Vercel rewrite');
  }
  const rewriteRules = rewrites.flatMap((rule, index) => {
    if (isNodeRewrite(rule)) return [];
    if (rule.destination !== '/index.html' || rule.source !== '/offer/(.*)' || rule.has.length === 0
      || rule.has.some(({ type }) => type !== 'query') || rule.missing.length !== 0) {
      throw new Error(`Unsupported Vercel rewrite: ${rule.source} -> ${rule.destination}`);
    }
    const earlier = rewrites.slice(0, index).filter((other) => pathsOverlap(other, rule));
    const expression = and(matchRule(rule), ...earlier.map((other) => not(matchRule(other))));
    return [{ name: `vercel_rewrite_${index}`, expression, source: rule.source, destination: rule.destination }];
  });
  const headerRules = headers.flatMap((rule, index) => {
    const keys = headerKeys(rule.headers);
    const later = headers.slice(index + 1).filter((other) => pathsOverlap(other, rule) && headersConflict(keys, headerKeys(other.headers)));
    const expression = and(matchRule(rule), ...later.map((other) => not(matchRule(other))));
    const headerMatch = parenthesize(expression);
    const rewritten = rewriteRules.filter((other) => other.source === rule.source)
      .map((other) => parenthesize(other.expression)).join(' || ');
    const renderHeaders = (name: string, match: string, overrides: boolean): string => {
      const isDefaultPolicy = ({ key }: { key: string }): boolean => !overrides && key === 'Content-Security-Policy';
      const renderBlock = (fields: typeof rule.headers, ...conditions: string[]): string[] => fields.length === 0 ? [] : [
        `header @${name} {`,
        ...conditions.map((condition) => `\t${condition}`),
        ...fields.map(({ key, value }) => `\t${overrides || !['Cache-Control', 'Content-Security-Policy'].includes(key) ? '>' : '?'}${key} ${JSON.stringify(value)}`),
        '}',
      ];
      return [
        emitMatcher(name, match),
        ...renderBlock(rule.headers.filter(isDefaultPolicy), everyFinalStatusExceptNotModified),
        ...renderBlock(rule.headers.filter((header) => !isDefaultPolicy(header))),
      ].join('\n');
    };
    const name = `vercel_header_${index}_0`;
    if (rewritten === '') return [renderHeaders(name, expression, false)];
    return [renderHeaders(name, `${headerMatch} && ${not(rewritten)}`, false),
      renderHeaders(`${name}_rewritten`, `${headerMatch} && ${parenthesize(rewritten)}`, true)];
  });
  return [
    '# Generated by app/scripts/generate-caddy-routes.ts from app/vercel.json. Regenerate instead of editing.',
    ...headerRules,
    ...rewriteRules.map(({ name, expression, destination }) => `${emitMatcher(name, expression)}\nrewrite @${name} ${destination}`),
  ].join('\n\n') + '\n';
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = join(import.meta.dirname, '..');
  const source: unknown = JSON.parse(readFileSync(join(app, 'vercel.json'), 'utf8'));
  writeFileSync(join(app, '../deploy/k8s/base/edge/caddy/vercel-routes.caddy'), generateCaddyRoutes(source));
}
