import type { MiddlewareHandler } from 'hono';

import { err, notFound } from '#core/domain/index.js';

import type { Env } from './env.js';
import { respond } from './respond.js';

export const INTERNAL_ROUTE_PATTERN = '/api/internal/*';

export const selectInternalRoutesProxyHeader = (
  env: Pick<Env, 'INTERNAL_ROUTES' | 'AUTH_TRUSTED_PROXY_HEADER'>,
): string | null =>
  env.INTERNAL_ROUTES === 'unproxied-only' && env.AUTH_TRUSTED_PROXY_HEADER !== 'direct'
    ? env.AUTH_TRUSTED_PROXY_HEADER ?? null
    : null;

/**
 * The ingress always writes the trusted client-address header, while a
 * port-forward reaches the pod without it, so its presence marks a request
 * that came through the public hosts.
 */
export const unproxiedInternalRoutes = (
  proxyHeader: string | null,
  logger: { warn(message: string): void },
): MiddlewareHandler =>
  async (c, next) => {
    if (proxyHeader !== null && c.req.header(proxyHeader) !== undefined) {
      logger.warn(`Refused ${c.req.method} ${JSON.stringify(c.req.path)}: internal routes are not served through the proxy`);
      return respond(err(notFound()));
    }
    await next();
  };
