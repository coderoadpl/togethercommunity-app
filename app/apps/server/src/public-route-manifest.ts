import type { RouterRoute } from 'hono/types';

import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';

import {
  BETTER_AUTH_API_PATH_PATTERN,
  BETTER_AUTH_EMAIL_VERIFICATION_PATH,
  BETTER_AUTH_MAGIC_LINK_PATH,
  BETTER_AUTH_PASSWORD_RESET_PATH,
  BETTER_AUTH_SIGN_UP_PATH,
} from '#adapters/auth/create-auth.js';
import { API_PATHS, API_ROUTES } from '#core/contract/index.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';

export type PublicRouteManifestEntry = {
  path: string;
  methods: readonly string[];
  mutating: boolean;
  why: string;
};

export const PUBLIC_ROUTE_MANIFEST: readonly PublicRouteManifestEntry[] = [
  { path: OAUTH2_ROUTES.discovery.path, methods: ['GET'], mutating: false, why: 'OpenID Connect discovery' },
  { path: OAUTH2_ROUTES.jwks.path, methods: ['GET'], mutating: false, why: 'Public OIDC signing keys' },
  { path: OAUTH2_ROUTES.authorize.path, methods: ['GET'], mutating: true, why: 'Rate-limited authorization request for a registered client' },
  { path: OAUTH2_ROUTES.token.path, methods: ['POST'], mutating: true, why: 'Confidential OAuth client exchanges a single-use authorization code' },
  { path: OAUTH2_ROUTES.userinfo.path, methods: ['GET', 'POST'], mutating: false, why: 'Scope-limited identity claims with an OAuth access token' },
  { path: DOMAIN_ROUTING_CHECK_PATH, methods: ['GET'], mutating: false, why: 'Bounded DNS domain routing challenge without tenant or session access' },
  { path: API_PATHS.publicMetaCapiConsent, methods: ['POST'], mutating: true, why: 'Rate-limited JSON consent decision with an opaque checkout or order credential; no cross-origin writes' },
  { path: '/offer/:slug', methods: ['GET'], mutating: false, why: 'Sales-link metadata and checkout redirect without creating sessions for crawlers; hosts without Checkout redirect to the Checkout origin or, with the built-in storefront, to the Storefront origin unless they serve the Storefront' },
  { path: API_PATHS.directSalesLinkCheckout, methods: ['POST'], mutating: true, why: 'Rate-limited direct sales-link checkout session creation' },
  { path: API_PATHS.publicOrderQr, methods: ['GET'], mutating: false, why: 'Opaque order token QR image without order or buyer details; verification requires staff authorization' },
  { path: API_PATHS.getPublicSalesLink, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Active workspace sales-link offer and product VAT lines' },
  { path: API_PATHS.getPublicSurvey, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Active workspace survey definition without an account' },
  { path: API_PATHS.submitSurvey, methods: ['OPTIONS'], mutating: false, why: 'Tenant-origin survey submission preflight' },
  { path: API_PATHS.submitSurvey, methods: ['POST'], mutating: true, why: 'Rate-limited survey responses with form token and honeypot checks' },
  { path: '/marketing/forms/:slug', methods: ['GET'], mutating: false, why: 'Hosted tenant newsletter signup form with explicit consent wording' },
  { path: '/marketing/forms/:slug/thanks', methods: ['GET'], mutating: false, why: 'Generic signup acknowledgement without recipient information' },
  { path: API_PATHS.submitMarketingSignupForm, methods: ['OPTIONS'], mutating: false, why: 'Form-specific allow-listed JSON submission preflight' },
  { path: API_PATHS.submitMarketingSignupForm, methods: ['POST'], mutating: true, why: 'Rate-limited public signup recording contacts, consent evidence and confirmation mail requests' },
  { path: '*', methods: ['GET'], mutating: true, why: 'Tenant redirects increment a rate-limited aggregate hit counter; documents of a surface the host does not serve answer 302 or 404; storefront paths answer 404 without the built-in storefront and, with it, Storefront hosts answer public HTML pages, the cart included (200 or the storefront 404 page; the cart is kept in the browser and never stored), the 302 of a product page to the hosted checkout, the /brand.css stylesheet and, under /shop/images, the bytes of the stored logo, favicon and public offer images those pages show, with an entity tag (304 when unchanged) and a request limit per client address, all built from workspace settings and the public offer; /cart?host= answers 302 to /cart on another host that serves the storefront of this workspace, passes on the rest of the query and takes the target host from the stored domains of the workspace or its platform address, never from the parameter as written; social previews remain read-only' },
  { path: '/manifest.webmanifest', methods: ['GET'], mutating: false, why: 'PWA web app manifest with tenant name' },
  { path: '/robots.txt', methods: ['GET'], mutating: false, why: 'Tenant crawler policy must bypass the SPA and social preview fallback' },
  { path: '/sitemap.xml', methods: ['GET'], mutating: false, why: 'Tenant public navigation must be discoverable at its canonical origin' },
  { path: '/api/health', methods: ['GET'], mutating: false, why: 'Runtime health check' },
  { path: '/api/health/live', methods: ['GET'], mutating: false, why: 'Process liveness check' },
  { path: '/api/health/ready', methods: ['GET'], mutating: false, why: 'Database and migration readiness check' },
  { path: API_PATHS.healthDeep, methods: ['GET'], mutating: false, why: 'Aggregated production readiness probe over every tenant' },
  { path: '/api/public/offer', methods: ['GET', 'OPTIONS'], mutating: false, why: 'Public offer discovery' },
  { path: API_PATHS.publicNavigation, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Anonymous tenant-home navigation' },
  { path: API_PATHS.publicSurfaces, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Surfaces of the requesting host and their origins' },
  { path: API_PATHS.publicCourseStructure, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Public course program without lesson content' },
  { path: API_PATHS.publicSpaceFeed, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Read-only feed of a publicly readable space' },
  { path: API_PATHS.publicSpaceThread, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Read-only thread of a publicly readable space' },
  { path: API_PATHS.publicSpaceEvents, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Read-only events of a publicly readable space' },
  { path: API_PATHS.publicSpaceEvent, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Read-only event of a publicly readable space' },
  { path: API_PATHS.publicImageAsset, methods: ['GET'], mutating: false, why: 'Tenant image assets (covers, branding) redirected from private BYO storage with cross-origin embedding allowed' },
  { path: API_PATHS.studentLessonEditions, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Free lesson preview editions with the current lesson access check' },
  { path: API_PATHS.studentLessonEdition, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Free lesson preview edition with the current lesson access check' },
  { path: API_PATHS.studentLesson, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Free lesson preview' },
  { path: API_PATHS.publicCheckoutSessionStatus, methods: ['GET', 'OPTIONS'], mutating: false, why: 'Rate-limited checkout payment confirmation with opt-in purchase analytics and, for Meta conversions, the order consent state with locale-resolved consent copy; no buyer name, email or address' },
  { path: '/api/public/payment-config', methods: ['GET', 'OPTIONS'], mutating: false, why: 'Checkout capability discovery' },
  { path: API_PATHS.publicParcelLocker, methods: ['GET'], mutating: false, why: 'Rate-limited same-origin parcel locker lookup at the carrier for a workspace with a locker delivery option; code pattern-checked before the call' },
  { path: API_PATHS.checkoutBillingLookup, methods: ['POST'], mutating: false, why: 'Rate-limited public JSON lookup of VAT register billing fields; no request-origin check and no changes to checkout' },
  { path: '/api/public/checkout/coupon', methods: ['POST', 'OPTIONS'], mutating: false, why: 'Read-only coupon validation' },
  { path: '/api/public/checkout/session', methods: ['OPTIONS'], mutating: false, why: 'Checkout session start preflight' },
  { path: '/api/public/checkout/session', methods: ['POST'], mutating: true, why: 'Checkout session start' },
  { path: API_PATHS.checkoutInlineRetire, methods: ['POST'], mutating: true, why: 'Rate-limited expiry of the inline payment session recorded for a random checkout attempt id; reveals only whether one was retired' },
  { path: '/api/public/auth-config', methods: ['GET', 'OPTIONS'], mutating: false, why: 'Login capability discovery' },
  { path: API_PATHS.checkoutTestTokenRedeem, methods: ['POST'], mutating: true, why: 'Rate-limited single-use exchange of a test purchase token minted in Studio for a host-only test-mode marker of the same workspace and host; one answer for every refusal' },
  { path: API_PATHS.accountEmailChangeConfirm, methods: ['POST'], mutating: true, why: 'Rate-limited single-use address change confirmation with an opaque token bound to the account, the new address and the workspace' },
  { path: '/api/public/auth-resolve', methods: ['POST', 'OPTIONS'], mutating: false, why: 'Constant sign-in method list; no identifier is read' },
  { path: BETTER_AUTH_MAGIC_LINK_PATH, methods: ['POST'], mutating: true, why: 'Login, recovery, and magic-link authentication surface' },
  { path: BETTER_AUTH_PASSWORD_RESET_PATH, methods: ['POST'], mutating: true, why: 'Login, recovery, and magic-link authentication surface' },
  { path: BETTER_AUTH_SIGN_UP_PATH, methods: ['POST'], mutating: true, why: 'Login, recovery, and magic-link authentication surface' },
  { path: BETTER_AUTH_EMAIL_VERIFICATION_PATH, methods: ['POST'], mutating: true, why: 'Login, recovery, and magic-link authentication surface' },
  { path: BETTER_AUTH_API_PATH_PATTERN, methods: ['GET'], mutating: false, why: 'Authentication callbacks and session reads' },
  { path: BETTER_AUTH_API_PATH_PATTERN, methods: ['POST'], mutating: true, why: 'Login, recovery, and magic-link authentication surface' },
  { path: API_ROUTES.furgonetkaWebhookReceiver.path, methods: ['POST'], mutating: true, why: 'Capability-scoped Furgonetka tracking signal' },
  { path: API_ROUTES.shipxWebhookProbe.path, methods: ['GET'], mutating: false, why: 'Capability-scoped InPost ShipX URL verification' },
  { path: API_ROUTES.shipxWebhookReceiver.path, methods: ['POST'], mutating: true, why: 'Capability-scoped InPost ShipX tracking signal' },
  { path: '/api/webhooks/stripe/:tenantId', methods: ['POST'], mutating: true, why: 'Stripe payment webhook' },
  { path: '/api/webhooks/stripe-organization/:organizationId', methods: ['POST'], mutating: true, why: 'Stripe payment webhook' },
  { path: '/api/webhooks/ses/:webhookToken', methods: ['POST'], mutating: true, why: 'Amazon SNS delivery webhook' },
  { path: '/u/:token', methods: ['GET'], mutating: false, why: 'Unsubscribe preference page' },
  { path: '/u/:token', methods: ['POST'], mutating: true, why: 'Unsubscribe preference changes' },
  { path: '/u/:token/confirm', methods: ['POST'], mutating: true, why: 'Unsubscribe preference changes' },
  { path: '/u/:token/all', methods: ['POST'], mutating: true, why: 'Unsubscribe preference changes' },
  { path: '/u/:token/preferences', methods: ['POST'], mutating: true, why: 'Unsubscribe preference changes from a form post; a body of another media type answers 415 and a malformed form 400' },
  { path: '/marketing/confirm/:token', methods: ['GET'], mutating: false, why: 'Double opt-in confirmation page' },
  { path: '/marketing/confirm/:token', methods: ['POST'], mutating: true, why: 'Double opt-in confirmation' },
  { path: '/legal/:slug', methods: ['GET'], mutating: false, why: 'Latest public legal document' },
  { path: '/legal/:slug/v/:version', methods: ['GET'], mutating: false, why: 'Versioned public legal document' },
] as const;

export const publicRouteManifestEntry = (
  route: Pick<RouterRoute, 'method' | 'path'>,
  manifest: readonly PublicRouteManifestEntry[] = PUBLIC_ROUTE_MANIFEST,
): PublicRouteManifestEntry | undefined =>
  manifest.find((entry) =>
    entry.methods.includes(route.method)
    && entry.path === (route.path === '/*' ? '*' : route.path),
  );

export const assertPublicRouteManifest = (
  routes: readonly RouterRoute[],
  manifest: readonly PublicRouteManifestEntry[],
): void => {
  const missing = routes
    .filter((route) => route.method !== 'ALL')
    .filter((route) =>
      publicRouteManifestEntry(route, manifest) === undefined,
    );
  if (missing.length === 0) return;
  throw new Error(
    `Public routes missing from manifest: ${missing.map((route) => `${route.method} ${route.path}`).join(', ')}`,
  );
};
