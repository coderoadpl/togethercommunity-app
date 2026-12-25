import { readFileSync } from 'node:fs';

export const evaluateMatcher = (expression: string, request: URL, userAgent: string): boolean => {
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

export const caddyEdge = (output: string) => {
  const routes = parseRoutes(output);
  return (document: string, upstreamHeaders?: HeadersInit, userAgent = '', status = 200) => {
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
};

export const committedCaddyEdge = () =>
  caddyEdge(readFileSync(new URL('../../deploy/k8s/base/edge/caddy/vercel-routes.caddy', import.meta.url), 'utf8'));
