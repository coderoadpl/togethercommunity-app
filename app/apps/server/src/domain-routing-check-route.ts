import type { Hono } from 'hono';
import { signDomainRouting } from '#adapters/crypto/domain-routing-hmac.js';
import { DOMAIN_ROUTING_CHECK_PATH, domainRoutingHost, domainRoutingNonce } from '#core/domain/domain-routing-challenge.js';
import type { AppVars } from './app-vars.js';
import { trustedClientIp } from './auth-network.js';

const MINUTE_MS = 60_000;
const GLOBAL_LIMIT = 1_200;
const PER_IP_LIMIT = 120;
const NO_STORE = { 'Cache-Control': 'no-store' };

const clientBucket = (ip: string | null): string => {
  if (ip === null) return '';
  if (!ip.includes(':')) return ip;
  return URL.parse(`http://[${ip}]/`)?.hostname ?? '';
};

const createMinuteLimiter = (now: () => number) => {
  const counts = new Map<string, number>();
  let minute = -1;
  let accepted = 0;
  return (ip: () => string | null): number | null => {
    const time = now();
    const currentMinute = Math.floor(time / MINUTE_MS);
    if (minute !== currentMinute) {
      minute = currentMinute;
      accepted = 0;
      counts.clear();
    }
    const retryAfter = () => Math.ceil(((minute + 1) * MINUTE_MS - time) / 1_000);
    if (accepted >= GLOBAL_LIMIT) return retryAfter();
    const key = clientBucket(ip());
    const count = counts.get(key) ?? 0;
    if (count >= PER_IP_LIMIT) return retryAfter();
    counts.set(key, count + 1);
    accepted += 1;
    return null;
  };
};

export const registerDomainRoutingCheck = (
  app: Hono<AppVars>,
  secret: string | undefined,
  trustedProxyHeader: string | null,
  now: () => number = Date.now,
): void => {
  const limit = createMinuteLimiter(now);
  app.get(DOMAIN_ROUTING_CHECK_PATH, (c) => {
    if (secret === undefined) return new Response(null, { status: 404, headers: NO_STORE });
    const url = c.req.url;
    const pathStart = url.indexOf('/', url.indexOf('://') + 3);
    const queryStart = url.indexOf('?', pathStart);
    if (url.slice(pathStart, queryStart === -1 ? undefined : queryStart) !== DOMAIN_ROUTING_CHECK_PATH) {
      return new Response(null, { status: 404, headers: NO_STORE });
    }
    if (c.req.raw.method !== 'GET') return new Response(null, { status: 405, headers: { ...NO_STORE, Allow: 'GET' } });
    const retryAfter = limit(() => trustedClientIp(c, trustedProxyHeader));
    if (retryAfter !== null) {
      return new Response(null, { status: 429, headers: { ...NO_STORE, 'Retry-After': String(retryAfter) } });
    }
    const authority = c.req.header('host');
    if (authority === undefined || Buffer.byteLength(authority) > 260 || queryStart === -1 || url.length - queryStart - 1 > 128) {
      return new Response(null, { status: 400, headers: NO_STORE });
    }
    const query = url.slice(queryStart + 1);
    if (Buffer.byteLength(query) > 128) return new Response(null, { status: 400, headers: NO_STORE });
    const host = domainRoutingHost(authority);
    const nonce = domainRoutingNonce(query);
    if (host === null || nonce === null) return new Response(null, { status: 400, headers: NO_STORE });
    return new Response(signDomainRouting(secret, host, nonce), {
      headers: { ...NO_STORE, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  });
};
