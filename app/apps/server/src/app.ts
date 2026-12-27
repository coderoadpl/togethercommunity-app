import { SHIPX_WEBHOOK_PREFIX } from '#core/contract/shipx.js';
import { FURGONETKA_WEBHOOK_PREFIX } from '#core/contract/furgonetka.js';
import { API_PATHS, API_ROUTES, SHOP_INTEGRATION_ROUTES, SHOP_ORDER_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES } from '#core/contract/index.js';
import { operatorTenantSecretGuard } from './operator-tenant-routes.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { NONCE, secureHeaders } from 'hono/secure-headers';
import type { RouterRoute } from 'hono/types';

import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { err, internal, notFound, validation } from '#core/domain/index.js';

import type { AppDeps } from './composition.js';
import type { AppVars } from './app-vars.js';
import { isMarketingSignupSubmissionPath, requestBodyLimit } from './body-limits.js';
import { trustedAuthRequest } from './auth-network.js';
import { hostClassGuard } from './host-class-guard.js';
import { applyOAuth2ResponseHeaders, checkOAuth2Boundary, isOAuth2Path } from './oauth2-routes.js';
import { impersonationGuard } from './impersonation-guard.js';
import { registerInternalRoutes } from './internal-app.js';
import { INTERNAL_ROUTE_PATTERN, unproxiedInternalRoutes } from './internal-route-source.js';
import { lockErrorAnswer } from './lock-error-answer.js';
import { secretFingerprintsGuard } from './secret-fingerprints.js';
import {
  assertPublicRouteManifest,
  PUBLIC_ROUTE_MANIFEST,
} from './public-route-manifest.js';
import { marketingSignupCorsMiddleware } from './marketing-signup-routes.js';
import { memberDownloadNavigation } from './member-download-navigation.js';
import { registerPublicRoutes } from './public-app.js';
import { storableRequestPath, withStorableQuery } from './public-request-text.js';
import { signInTimingMiddleware } from './sign-in-timing.js';
import { publicRateLimitMiddleware } from './public-rate-limit.js';
import { respond, retryAfterHeaders } from './respond.js';
import { requestOriginGuard } from './request-origin.js';
import { assertRequestOriginCoverage } from './request-origin-policy.js';
import { assertRouteHostClassCoverage } from './route-host-class.js';
import { routePathMatches } from './route-path-matches.js';
import { shopManagementKeysSwitchMiddleware } from './shop-machine-auth.js';
import { registerSocialPreviewRoute } from './social-preview.js';
import { registerTenantRedirects } from './tenant-redirects.js';
import { recordException, telemetryMiddleware } from './telemetry.js';

const betterAuthPathPrefix = BETTER_AUTH_API_PATH_PATTERN.slice(0, -1);
const isServerRenderedDocument = (path: string): boolean =>
  ['/u/', '/marketing/', '/legal/', '/offer/'].some((prefix) => path.startsWith(prefix));
const INPOST_GEOWIDGET_ORIGIN = 'https://geowidget.inpost.pl';
const STRIPE_JS_ORIGINS = 'https://js.stripe.com https://*.js.stripe.com';
const STRIPE_FRAME_ORIGINS = `${STRIPE_JS_ORIGINS} https://hooks.stripe.com`;
const STRIPE_API_ORIGIN = 'https://api.stripe.com';

const storefrontDocumentPolicy = (nonce: string, checkoutOrigin: string): string => [
  "default-src 'self'",
  `script-src 'self' 'nonce-${nonce}'`,
  `style-src 'self' 'nonce-${nonce}'`,
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${new URL(checkoutOrigin).origin}`,
  "frame-ancestors 'none'",
].join('; ');

const STOREFRONT_IMAGE_POLICY = "default-src 'none'; frame-ancestors 'none'; sandbox";

const isCheckoutFormDocument = (path: string, query: (key: string) => string | undefined): boolean =>
  query('status') !== 'success' && (path.startsWith('/checkout/')
    || (path.startsWith('/offer/') && (query('checkout') === 'together' || query('status') === 'cancelled')));

const isSpaDocument = (path: string): boolean =>
  path !== '/api' && !path.startsWith('/api/') && !isServerRenderedDocument(path);

const isPlatformSignInClientPath = (path: string): boolean =>
  path === '/api/platform/sign-in-clients' || path.startsWith('/api/platform/sign-in-clients/');
const signInClientActivationRoutes = Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES);
const isSignInClientActivationRoute = (method: string, path: string): boolean => signInClientActivationRoutes.some((route) =>
  route.method === (method === 'HEAD' ? 'GET' : method) && routePathMatches(route.path, path),
);

const isPublicImageAssetPath = (path: string): boolean =>
  routePathMatches(API_ROUTES.publicImageAsset.path, path)
  && path.split('/').slice(1).every((segment) => segment.length > 0);

const redactedApiPath = (routes: RouterRoute[], requestPath: string): string => {
  const route = routes.find((candidate) =>
    candidate.method !== 'ALL'
    && !candidate.path.includes('*')
    && routePathMatches(candidate.path, requestPath),
  );
  return route?.path ?? '/api/*';
};

const apiNotFoundMessage = (routes: RouterRoute[], method: string, requestPath: string): string =>
  `No API route for ${method} ${redactedApiPath(routes, requestPath)}`;

const isFurgonetkaPath = (path: string): boolean =>
  path.startsWith(FURGONETKA_WEBHOOK_PREFIX) || [API_ROUTES.furgonetkaSettings.path, SHOP_INTEGRATION_ROUTES.furgonetkaSettings.path]
    .some((base) => path === base || path.startsWith(`${base}/`))
  || [API_ROUTES.furgonetkaShipment.path, SHOP_ORDER_ROUTES.furgonetkaShipment.path, API_ROUTES.organizationFurgonetkaSettings.path]
    .some((base) => routePathMatches(base, path) || routePathMatches(`${base}/*`, path));

const sensitiveCarrier = (path: string): 'ShipX' | 'Furgonetka' | null => {
  if (path.startsWith(SHIPX_WEBHOOK_PREFIX) || path === API_ROUTES.shipxWebhook.path) return 'ShipX';
  return isFurgonetkaPath(path) ? 'Furgonetka' : null;
};

export const buildApp = (deps: AppDeps) => {
  const app = new Hono<AppVars>({ getPath: (request): string => storableRequestPath(request, app.routes) });

  app.use('*', async (c, next) => {
    const privateResponse = sensitiveCarrier(c.req.path) !== null;
    if (privateResponse) c.header('cache-control', 'private, no-store');
    if (c.req.path === API_ROUTES.furgonetkaOAuthCallback.path
      || routePathMatches(API_ROUTES.organizationFurgonetkaOAuthCallback.path, c.req.path)) c.set('noReferrer', true);
    const checkoutSuccessPath = ['/checkout/', '/offer/'].some((prefix) => c.req.path.startsWith(prefix))
      && c.req.query('status') === 'success';
    const dormantActivation = !deps.signInClientActivation.providerEnabled && isSignInClientActivationRoute(c.req.method, c.req.path);
    const providerBoundary = isOAuth2Path(c.req.path) || isPlatformSignInClientPath(c.req.path) || dormantActivation;
    await secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", NONCE],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: isSpaDocument(c.req.path) || checkoutSuccessPath
          ? ["'self'", 'https:']
          : ["'self'", 'https://*.sentry.io'],
        fontSrc: ["'self'", 'data:'],
        imgSrc: ["'self'", 'data:', 'https:'],
        frameSrc: ['https:'],
        objectSrc: ["'none'"],
        formAction: ["'self'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
      crossOriginResourcePolicy: c.req.method === API_ROUTES.publicImageAsset.method
        && isPublicImageAssetPath(c.req.path) ? 'cross-origin' : 'same-origin',
      referrerPolicy: 'strict-origin-when-cross-origin',
    })(c, async () => {
      const denied = providerBoundary ? checkOAuth2Boundary(c, deps, dormantActivation) : null;
      if (denied === null) await next();
      else c.res = denied;
    });
    if (providerBoundary) applyOAuth2ResponseHeaders(c);
    if (privateResponse) c.res.headers.set('cache-control', 'private, no-store');
    if (c.get('noReferrer') === true) c.res.headers.set('referrer-policy', 'no-referrer');
    const redirectOrigin = c.get('signupRedirectOrigin');
    let policy = c.res.headers.get('content-security-policy');
    if (policy === null) return;
    const storefrontDocument = c.get('storefrontDocument');
    if (storefrontDocument !== undefined) {
      const unchanged = c.res.status === 304;
      const unchangedImage = unchanged && storefrontDocument.document === 'image';
      if (unchanged && !unchangedImage) {
        c.res.headers.delete('content-security-policy');
        return;
      }
      c.res.headers.set('content-security-policy', unchangedImage || c.res.headers.get('content-type')?.startsWith('image/') === true
        ? STOREFRONT_IMAGE_POLICY
        : storefrontDocumentPolicy(c.get('secureHeadersNonce') ?? '', storefrontDocument.checkoutOrigin));
      return;
    }
    const htmlDocument = c.req.method === 'GET' && c.res.status === 200
      && c.res.headers.get('content-type')?.split(';')[0] === 'text/html';
    if (checkoutSuccessPath && htmlDocument) {
      policy = policy.replace(/script-src [^;]+/, '$& https://www.googletagmanager.com/gtag/ https://connect.facebook.net');
    }
    if (htmlDocument && isCheckoutFormDocument(c.req.path, (key) => c.req.query(key))) {
      policy = policy
        .replace(/script-src [^;]+/, `$& ${INPOST_GEOWIDGET_ORIGIN}`)
        .replace(/style-src [^;]+/, `$& ${INPOST_GEOWIDGET_ORIGIN}`);
      if (deps.stripeElementsEnabled === true) {
        policy = policy
          .replace(/script-src [^;]+/, `$& ${STRIPE_JS_ORIGINS}`)
          .replace(/connect-src [^;]+/, `$& ${STRIPE_API_ORIGIN}`)
          .replace(/frame-src [^;]+/, `$& ${STRIPE_FRAME_ORIGINS}`);
      }
    }
    if (redirectOrigin !== undefined) policy = policy.replace("form-action 'self'", `form-action 'self' ${redirectOrigin}`);
    c.res.headers.set('content-security-policy', policy);
  });
  app.use('*', marketingSignupCorsMiddleware(deps));
  app.use('*', telemetryMiddleware);
  app.use('/api/*', shopManagementKeysSwitchMiddleware(deps.shopManagementKeysSwitch));
  app.use('*', async (c, next) => {
    const maxSize = requestBodyLimit(c.req.method, c.req.path);
    if (maxSize === undefined) {
      await next();
      return;
    }
    return bodyLimit({
      maxSize,
      onError: () => isMarketingSignupSubmissionPath(c.req.path) || c.req.path.startsWith(FURGONETKA_WEBHOOK_PREFIX) || c.req.path.startsWith(SHIPX_WEBHOOK_PREFIX) ? new Response(null, { status: 413 }) : respond(err(validation(`Request body exceeds the ${maxSize} byte limit`))),
    })(c, next);
  });
  app.use(INTERNAL_ROUTE_PATTERN, unproxiedInternalRoutes(deps.internalRoutesProxyHeader, deps.logger));
  app.use('*', signInTimingMiddleware(deps.signInTelemetrySecret));
  app.use('*', publicRateLimitMiddleware(deps));
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith(betterAuthPathPrefix)) {
      await next();
      return;
    }
    const routeExists = app.routes.some((route) =>
      route.method !== 'ALL'
      && route.path !== '/*'
      && route.method === c.req.method
      && routePathMatches(route.path, c.req.path),
    );
    if (!routeExists) {
      return respond(err(notFound(apiNotFoundMessage(app.routes, c.req.method, c.req.path))));
    }
    await next();
  });
  app.use('/api/*', hostClassGuard(deps, (c) => respond(err(notFound(apiNotFoundMessage([], c.req.method, c.req.path))))));
  app.use(API_PATHS.memberProductDownload, memberDownloadNavigation);
  app.use('/api/*', requestOriginGuard(deps));
  app.use(API_PATHS.operatorTenantProvision, operatorTenantSecretGuard(deps.operatorSecret));
  app.use(API_PATHS.operatorErasureBackfill, operatorTenantSecretGuard(deps.operatorSecret));
  app.use(API_PATHS.operatorTenantReadiness, operatorTenantSecretGuard(deps.operatorSecret));
  app.use(API_PATHS.secretFingerprints, secretFingerprintsGuard(deps));
  app.use(API_PATHS.operatorOrganizationCreate, operatorTenantSecretGuard(deps.operatorSecret));
  app.use(API_PATHS.operatorOrganizationLimits, operatorTenantSecretGuard(deps.operatorSecret));
  const guardImpersonation = impersonationGuard(deps);
  app.use('*', (c, next) => isOAuth2Path(c.req.path) ? next() : guardImpersonation(c, next));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    const carrier = sensitiveCarrier(c.req.path);
    recordException(isOAuth2Path(c.req.path) ? new Error('OAuth request failed')
      : carrier === null ? error : new Error(`${carrier} request failed`));
    const answer = lockErrorAnswer(error, c.req) ?? internal();
    return respond(err(answer), { headers: retryAfterHeaders(answer) });
  });

  const publicRouteStart = app.routes.length;
  registerPublicRoutes(app, deps);
  assertPublicRouteManifest(app.routes.slice(publicRouteStart), PUBLIC_ROUTE_MANIFEST);
  app.use('/api/*', async (c, next) => {
    c.req.raw = withStorableQuery(c.req.raw);
    await next();
  });
  registerInternalRoutes(app, deps);
  app.all('/api/*', (c) =>
    c.req.path.startsWith(betterAuthPathPrefix)
      ? deps.auth.handler(trustedAuthRequest(c, c.req.raw, deps.authTrustedProxyHeader))
      : respond(err(notFound(apiNotFoundMessage(app.routes, c.req.method, c.req.path)))),
  );
  const socialRouteStart = app.routes.length;
  registerTenantRedirects(app, deps);
  registerSocialPreviewRoute(app, deps);
  assertPublicRouteManifest(app.routes.slice(socialRouteStart), PUBLIC_ROUTE_MANIFEST);
  assertRequestOriginCoverage(app.routes);
  assertRouteHostClassCoverage(app.routes);

  return app;
};
