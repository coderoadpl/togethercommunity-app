import type { Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';

import {
  OAUTH2_ISSUER_PATH, OAUTH2_ROUTES, oauth2ConsentDecisionInputSchema, oauth2ConsentRequestIdSchema,
} from '#core/contract/oauth2.js';
import { err, impersonationCookieName, notFound, type AppError } from '#core/domain/index.js';
import type { OAuth2Error } from '#core/domain/oauth2.js';
import type { OAuth2Crypto, OAuth2Signing } from '#core/server/oauth2-ports.js';
import type { AuthPort, Clock, PublicRateLimitReader, PublicRateLimitRepository } from '#core/server/ports.js';
import type { SessionAuthenticationReader } from '#core/server/session-authentication.js';
import { authorizeOAuth2 } from '#core/server/usecases/oauth2/authorize.js';
import { decideOAuth2Consent, getOAuth2Consent } from '#core/server/usecases/oauth2/consent.js';
import { oauth2Discovery } from '#core/server/usecases/oauth2/discovery.js';
import type { OAuth2Deps } from '#core/server/usecases/oauth2/shared.js';
import { exchangeOAuth2Token } from '#core/server/usecases/oauth2/token.js';
import { oauth2Userinfo } from '#core/server/usecases/oauth2/userinfo.js';
import { checkRateLimitWindow, claimRateLimitWindow, type PublicRateLimitDeps } from '#core/server/usecases/public-rate-limit.js';

import type { AppVars } from './app-vars.js';
import { trustedClientIp } from './auth-network.js';
import { oauth2TokenForm } from './oauth2-token-request.js';
import { respond, retryAfterHeaders } from './respond.js';
import { recordAppError } from './telemetry.js';

export type OAuth2RouteDeps = OAuth2Deps & {
  crypto: OAuth2Crypto;
  signing: OAuth2Signing;
  rateLimitReader: PublicRateLimitReader;
};

interface RouteDeps {
  oauth2?: OAuth2RouteDeps;
  authPort: Pick<AuthPort, 'getAuthenticatedUser'>;
  sessionAuthentication: SessionAuthenticationReader;
  secureCookies: boolean;
  rateLimitBuckets: PublicRateLimitRepository;
  authTrustedProxyHeader: string | null;
  clock: Clock;
}

export const isOAuth2Path = (path: string): boolean => path === OAUTH2_ISSUER_PATH || path.startsWith(`${OAUTH2_ISSUER_PATH}/`);
const metadataPath = (path: string): boolean => path === OAUTH2_ROUTES.discovery.path || path === OAUTH2_ROUTES.jwks.path;

const isOAuth2IssuerHost = (request: Request, issuer: string): boolean => {
  const host = request.headers.get('host') ?? new URL(request.url).host;
  if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?$/iu.test(host)) return false;
  const origin = new URL(issuer);
  return URL.parse(`${origin.protocol}//${host}`)?.host === origin.host;
};

export const applyOAuth2ResponseHeaders = (c: Context<AppVars>): void => {
  const path = c.req.path;
  if (metadataPath(path) && c.res.status === 200) return;
  c.res.headers.set('cache-control', 'no-store');
  c.res.headers.set('pragma', 'no-cache');
  if (path === OAUTH2_ROUTES.authorize.path || path.startsWith(`${OAUTH2_ISSUER_PATH}/consent-requests/`)) {
    c.res.headers.set('referrer-policy', 'no-referrer');
    c.res.headers.set('x-frame-options', 'DENY');
  }
};

export const checkOAuth2Boundary = (c: Context<AppVars>, deps: Pick<RouteDeps, 'oauth2'>, dormantActivation: boolean): Response | null => {
  if (dormantActivation || deps.oauth2 === undefined || !isOAuth2IssuerHost(c.req.raw, deps.oauth2.issuer)) {
    return respond(err(notFound('OAuth endpoint not found')));
  }
  if (c.req.path === OAUTH2_ROUTES.authorize.path && c.req.raw.method !== 'GET') {
    return new Response(null, { status: 405, headers: { allow: 'GET' } });
  }
  return null;
};

const jsonError = (c: Context<AppVars>, error: OAuth2Error, status: 400 | 401 | 403 = 400) => c.json({ error }, status);
const tokenThrottle = (error: AppError) => {
  recordAppError(error);
  return Response.json({ error: 'temporarily_unavailable', error_description: error.message }, {
    status: 429, headers: retryAfterHeaders(error),
  });
};
const metadata = { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' };
const minute = 60_000;

const mediaType = (c: Context<AppVars>) => c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
const cookiesOnly = (request: Request): Headers => {
  const headers = new Headers();
  const cookie = request.headers.get('cookie');
  if (cookie !== null) headers.set('cookie', cookie);
  return headers;
};
const oauth2Session = async (c: Context<AppVars>, deps: RouteDeps, headers: Headers) =>
  !headers.has('cookie') || getCookie(c, impersonationCookieName(deps.secureCookies)) !== undefined
    ? null : deps.authPort.getAuthenticatedUser(headers);

const clientIp = (c: Context<AppVars>, deps: RouteDeps): string => trustedClientIp(c, deps.authTrustedProxyHeader) ?? 'unattributed';
const limiter = (deps: RouteDeps): PublicRateLimitDeps => ({ buckets: deps.rateLimitBuckets, clock: deps.clock });
const rateLimit = (scope: string, key: string, limit: number, deps: RouteDeps) =>
  claimRateLimitWindow({ scope, key, window: { limit, windowMs: minute } }, limiter(deps));

const token = async (c: Context<AppVars>, deps: RouteDeps, oauth2: OAuth2RouteDeps) => {
  if (mediaType(c) !== 'application/x-www-form-urlencoded') return jsonError(c, 'invalid_request');
  const authorization = c.req.header('authorization');
  const invalidClient = () => {
    if (/^Basic(?:\s|$)/iu.test(authorization ?? '')) c.header('www-authenticate', 'Basic realm="together"');
    return jsonError(c, 'invalid_client', 401);
  };
  const form = await c.req.raw.text().catch(() => null);
  if (form === null) return jsonError(c, 'invalid_request');
  const parsed = oauth2TokenForm(new URLSearchParams(form), authorization);
  if (!parsed.ok) return parsed.error === 'invalid_client' ? invalidClient() : jsonError(c, parsed.error);
  const input = parsed.value;
  const key = `${input.clientId}:${clientIp(c, deps)}`;
  const rate = await rateLimit('oauth2-token:client-ip', key, 30, deps);
  if (!rate.ok) return tokenThrottle(rate.error);
  const failureBucket = { scope: 'oauth2-token:client-failure', key, window: { limit: 5, windowMs: minute } };
  const available = await checkRateLimitWindow(failureBucket, { buckets: oauth2.rateLimitReader, clock: deps.clock });
  if (!available.ok) return tokenThrottle(available.error);
  const result = await exchangeOAuth2Token(input, oauth2);
  if (result.ok) return c.json(result.value);
  if (result.error === 'invalid_client') {
    const failures = await claimRateLimitWindow(failureBucket, limiter(deps));
    return failures.ok ? invalidClient() : tokenThrottle(failures.error);
  }
  return jsonError(c, result.error);
};

const userinfo = async (c: Context<AppVars>, oauth2: OAuth2RouteDeps) => {
  if (c.req.query('access_token') !== undefined || (c.req.raw.body !== null && await c.req.raw.text().catch(() => null) !== '')) {
    return jsonError(c, 'invalid_request');
  }
  const result = await oauth2Userinfo(c.req.header('authorization'), oauth2);
  if (result.ok) return c.json(result.value);
  c.header('www-authenticate', 'Bearer error="invalid_token"');
  return jsonError(c, result.error, 401);
};

const withProvider = (deps: RouteDeps, handler: (c: Context<AppVars>, oauth2: OAuth2RouteDeps) => Response | Promise<Response>) =>
  (c: Context<AppVars>) => deps.oauth2 === undefined ? respond(err(notFound('OAuth endpoint not found'))) : handler(c, deps.oauth2);

export const registerPublicOAuth2Routes = (app: Hono<AppVars>, deps: RouteDeps): void => {
  app.get(OAUTH2_ROUTES.discovery.path, withProvider(deps, (c, oauth2) => c.json(oauth2Discovery(oauth2.issuer), 200, metadata)));
  app.get(OAUTH2_ROUTES.jwks.path, withProvider(deps, (c, oauth2) => c.json(oauth2.signing.jwks(), 200, metadata)));
  app.get(OAUTH2_ROUTES.authorize.path, withProvider(deps, async (c, oauth2) => {
    const rate = await rateLimit('oauth2-authorize:ip', clientIp(c, deps), 60, deps);
    if (!rate.ok) return respond(rate, { headers: retryAfterHeaders(rate.error) });
    const readSession = async () => {
      const headers = cookiesOnly(c.req.raw);
      const user = await oauth2Session(c, deps, headers);
      return user === null ? null : { user, authenticatedAt: await deps.sessionAuthentication.read(headers, user.sessionId) };
    };
    return c.redirect(await authorizeOAuth2(new URL(c.req.url).searchParams, oauth2, readSession), 302);
  }));
  app.post(OAUTH2_ROUTES.token.path, withProvider(deps, (c, oauth2) => token(c, deps, oauth2)));
  app.get(OAUTH2_ROUTES.userinfo.path, withProvider(deps, userinfo));
  app.post(OAUTH2_ROUTES.userinfoPost.path, withProvider(deps, userinfo));
};

const consentError = (c: Context<AppVars>, failure: { error: 'not_found' | 'reauthentication_required' } | { error: 'access_denied'; redirectTo?: string }) => {
  if (failure.error === 'not_found') return respond(err(notFound('OAuth consent request not found')));
  if (failure.error === 'reauthentication_required') return c.json(failure, 409);
  return c.json(failure, 403);
};

export const registerConsentOAuth2Routes = (app: Hono<AppVars>, deps: RouteDeps): void => {
  const consent = (method: 'read' | 'decide') => withProvider(deps, async (c, oauth2) => {
    const headers = cookiesOnly(c.req.raw);
    const user = await oauth2Session(c, deps, headers);
    if (user === null) return c.json({ error: 'login_required' }, 401);
    const id = oauth2ConsentRequestIdSchema.safeParse(c.req.param('id'));
    if (!id.success) return consentError(c, { error: 'not_found' });
    if (method === 'read') {
      const outcome = await getOAuth2Consent(id.data, user, oauth2);
      return outcome.ok ? c.json(outcome.value) : consentError(c, outcome.error);
    }
    if (mediaType(c) !== 'application/json') return jsonError(c, 'invalid_request');
    const parsed = oauth2ConsentDecisionInputSchema.safeParse(await c.req.raw.json().catch(() => null));
    if (!parsed.success) return jsonError(c, 'invalid_request');
    const outcome = await decideOAuth2Consent({ id: id.data, user, decision: parsed.data.decision,
      readAuthentication: () => deps.sessionAuthentication.read(headers, user.sessionId),
    }, oauth2);
    return outcome.ok ? c.json(outcome.value) : consentError(c, outcome.error);
  });
  app.get(OAUTH2_ROUTES.consentRequest.path, consent('read'));
  app.post(OAUTH2_ROUTES.consentDecision.path, consent('decide'));
};
