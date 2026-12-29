import { registerPublicOAuth2Routes } from './oauth2-routes.js';

import { registerFurgonetkaWebhookReceiver } from './furgonetka-webhook-routes.js';
import { registerShipxWebhookReceiver } from './shipx-webhook-routes.js';
import { currencyParameterSchema, SALES_LINK_VARIANT_PARAM, parseSalesLinkVariantParams, trimTrailing } from '#core/domain/index.js';
import { createHash } from 'node:crypto';
import { buyerFacingPayment } from './buyer-payment.js';
import { CHECKOUT_MODE_CHANGED_MESSAGE, isStripeTermsUrlMissing, publicShippingRates, SALES_LINK_TIME_ZONE, salesLinkAvailable } from '#core/domain/index.js';
import { getCookie } from 'hono/cookie';
import { registerPublicMetaCapiRoutes } from './meta-capi-routes.js';
import { registerAccountEmailChangeConfirmRoute } from './account-email-change-routes.js';
import { registerPublicMarketingSignupRoutes } from './marketing-signup-routes.js';
import { registerOrganizationStripeWebhookRoute } from './organization-stripe-webhook-route.js';
import { type Context, type Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';

import {
  BETTER_AUTH_API_PATH_PATTERN,
  BETTER_AUTH_EMAIL_VERIFICATION_PATH,
  BETTER_AUTH_MAGIC_LINK_PATH,
  BETTER_AUTH_PASSWORD_RESET_PATH,
  BETTER_AUTH_SIGN_UP_PATH,
} from '#adapters/auth/create-auth.js';
import {
  surveyContracts,
  salesLinkContracts,
  lessonEditionsOutputSchema,
  API_PATHS,
  authResolveRequestSchema,
  checkoutCartSessionRequestSchema,
  checkoutBillingLookupInputSchema,
  checkoutSessionRequestSchema,
  couponCartCheckoutValidationRequestSchema,
  isCheckoutCartRequest,
  publicCheckoutSessionStatusInputSchema,
  couponCheckoutValidationRequestSchema,
  courseStructureOutputSchema,
  discussionOutputSchema,
  eventOutputSchema,
  eventsListOutputSchema,
  publicNavigationOutputSchema,
  publicOfferOutputSchema,
  publicOfferQuerySchema,
  publicSurfacesOutputSchema,
  spaceFeedOutputSchema,
  studentLessonOutputSchema,
  STRIPE_WEBHOOK_PATH_PATTERN,
  TENANT_HEADER
} from '#core/contract/index.js';
import {
  capabilitiesForPrincipal,
  DEFAULT_LANGUAGE,
  emailBrandingFrom,
  err,
  internal,
  isStandalonePurchasable,
  languageSchema,
  MAGIC_LINK_LANGUAGE_HEADER,
  normalizeEmail,
  notFound,
  ok,
  publicStockVersion,
  resolveEmailLanguage,
  tenantNotFound,
  unauthorized,
  unavailable,
  validation,
  type AppError,
  type EmailBranding,
  type FreeCheckoutEvent,
  type Identity,
  type Language,
  type Member,
  type Result,
  type TenantSettings,
} from '#core/domain/index.js';
import {
  getPublicSurvey,
  submitSurvey,
  listLessonEditions,
  checkoutPaymentSource,
  fulfilFreeCheckout,
  fulfillStripeWebhook,
  routeWorkspaceStripeWebhook,
  getPaymentConfig,
  getCheckoutSessionStatus,
  testCheckoutRejection,
  getPlayableLesson,
  findPublicCourse,
  getPublicCourseStructure,
  getPublicImageAssetUrl,
  getPublicNavigation,
  getPublicOffer,
  getPublicOrderQr,
  getPublicSalesLink,
  listPublicSalesLinks,
  getPublicSpaceEvent,
  getPublicSpaceEvents,
  getPublicSpaceFeed,
  getPublicSpaceThread,
  getPublicSurfaceMap,
  describeInstance,
  resolveIdentity,
  resolveSignInMethods,
  marketingConfirmationBaseUrl,
  resolveSurfaceOrigin,
  signInLinkOrigin,
  resolveTenant,
  lookupCheckoutBilling,
  startCheckoutSession,
  hasStripeTestSession,
  ensureMember,
  validateCartCoupon,
  validateCartSelection,
  acceptedCheckoutReturnOrigins,
  validateCheckoutSelection,
  validateCouponForCheckout,
  validateTermsConsent,
  buildCheckoutConsentCapture,
  resolveCheckoutInvoiceRequest,
  type ResolvedTenant
} from '#core/server/index.js';

import type { AppDeps } from './composition.js';
import { checkoutProductPricing, withCheckoutShipping } from '#core/server/usecases/checkout-selection.js';
import { unlockedCheckoutShippingRates } from '#core/server/usecases/coupon-checkout.js';
import { readJson, requireJsonContentType } from './read-json.js';
import { claimPublicBillingLookup } from './public-rate-limit.js';
import { storableParameter, withStorableQuery } from './public-request-text.js';
import type { AppVars } from './app-vars.js';
import { checkoutConsentEvidence, trustedAuthRequest } from './auth-network.js';
import { registerCrawlerFiles } from './crawler-files.js';
import { stripeTestCheckoutIdentity } from './stripe-test-checkout-identity.js';
import { checkoutTestMarkerBuyer, clearCheckoutTestModes, registerCheckoutTestPurchaseRoute } from './checkout-test-purchase-routes.js';
import { registerDirectSalesLinkRoutes } from './direct-sales-link-routes.js';
import { registerPublicParcelLockerRoutes } from './parcel-locker-routes.js';
import { registerCheckoutInlineRetireRoute } from './checkout-inline-retire-route.js';
import { directSalesLinkCopy } from './direct-sales-link-page.js';
import { registerDeepHealthRoute } from './deep-health-route.js';
import { registerDomainRoutingCheck } from './domain-routing-check-route.js';
import { registerManifestRoute } from './manifest.js';
import { registerPublicMarketingRoutes } from './marketing-routes.js';
import {
  PUBLIC_REVALIDATED_CACHE_CONTROL,
  plainInternalError,
  respond,
  respondNotModified,
  retryAfterHeaders,
} from './respond.js';
import { registerTenantScopedCors } from './tenant-cors.js';

const registerOpenCors = (
  app: Hono<AppVars>,
  path: string,
  method: 'GET' | 'POST',
  excludedPath?: string,
): void => {
  app.options(path, async (c, next) => {
    if (c.req.path === excludedPath) {
      await next();
      return c.res;
    }
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': `${method}, OPTIONS`,
        'access-control-allow-headers': `${TENANT_HEADER}, content-type, if-none-match`,
        'access-control-max-age': '60',
      },
    });
  });
  const middleware = cors({
    origin: '*',
    allowMethods: [method],
    allowHeaders: [TENANT_HEADER, 'content-type', 'if-none-match'],
    maxAge: 60,
  });
  app.use(path, async (c, next) => {
    if (c.req.path === excludedPath) {
      await next();
      return;
    }
    return middleware(c, next);
  });
};

const PUBLIC_SURFACES_CACHE_CONTROL = 'public, max-age=30';

const HEADER_VALUE_TEXT = /^[\t\x20-\x7e\x80-\xff]*$/u;

const entityTagText = (storedId: string): string =>
  HEADER_VALUE_TEXT.test(storedId) ? storedId : encodeURIComponent(storedId);

const publicHeaders = (etag?: string): Headers => {
  const headers = new Headers({
    vary: `Host, ${TENANT_HEADER}`,
  });
  if (etag) headers.set('etag', etag);
  return headers;
};

const respondPublic = <T>(result: Result<T, AppError>, etag?: string): Response => {
  return respond(result, {
    cacheControl: etag === undefined ? 'no-store' : PUBLIC_REVALIDATED_CACHE_CONTROL,
    headers: publicHeaders(etag),
  });
};

const emailBranding = async (
  deps: AppDeps,
  tenantId: string,
  baseUrl: string,
): Promise<EmailBranding | undefined> => {
  const settings = await deps.tenants.findSettings(tenantId);
  return settings === null ? undefined : emailBrandingFrom(settings, baseUrl);
};

const EMAIL_MAX_LENGTH = 254;

const authEmailBodySchema = z.object({ email: z.string().email().max(EMAIL_MAX_LENGTH) });

const authEmailLanguage = async (
  member: Member | null,
  resolved: ResolvedTenant | null,
  requested: Language | null,
  deps: AppDeps,
): Promise<Language> => {
  if (resolved === null) return requested ?? DEFAULT_LANGUAGE;
  const settings = await deps.tenants.findSettings(resolved.tenant.id);
  return resolveEmailLanguage(member?.language, requested, settings?.defaultLanguage);
};

const platformAuthBaseUrl = (hostHeader: string, deps: AppDeps): string | null => {
  const host = trimTrailing(hostHeader.split(':')[0] ?? '', '.').toLowerCase();
  if (deps.platformHost === null || host !== deps.platformHost.toLowerCase()) return null;
  const url = new URL(deps.appBaseUrl);
  url.hostname = deps.platformHost;
  return url.origin;
};

const withAuthDeliveryContext = async (
  c: Context,
  deps: AppDeps,
  setContext: (input: {
    email: string;
    resolved: ResolvedTenant | null;
    tenantId?: string;
    baseUrl: string;
    language: Language;
  }) => Promise<void> | void,
  clearContext: (email: string) => void,
): Promise<Response> => {
  requireJsonContentType(c.req.raw);
  const rawBody = await c.req.text();
  let payload: unknown = null;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    payload = null;
  }
  const parsedBody = authEmailBodySchema.safeParse(payload);
  const email = parsedBody.success ? parsedBody.data.email : null;
  if (email !== null) {
    const tenant = await resolveTenant(
      c.req.header('host') ?? '',
      c.req.header(TENANT_HEADER) ?? null,
      deps,
    );
    const resolved = tenant.ok ? tenant.value : null;
    const member = resolved === null
      ? null
      : await deps.members.findByEmail(resolved.tenant.id, normalizeEmail(email));
    const headerLanguage = languageSchema.safeParse(c.req.header(MAGIC_LINK_LANGUAGE_HEADER));
    await setContext({
      email,
      resolved,
      ...(resolved !== null && member !== null ? { tenantId: resolved.tenant.id } : {}),
      baseUrl: platformAuthBaseUrl(c.req.header('host') ?? '', deps)
        ?? await signInLinkOrigin(resolved, deps.surfaceOrigins),
      language: await authEmailLanguage(
        member,
        resolved,
        headerLanguage.success ? headerLanguage.data : null,
        deps,
      ),
    });
  }
  try {
    return await deps.auth.handler(trustedAuthRequest(
      c,
      new Request(c.req.url, { method: 'POST', headers: c.req.raw.headers, body: rawBody }),
      deps.authTrustedProxyHeader,
    ));
  } finally {
    if (email !== null) clearContext(email);
  }
};

const anonymousIdentity = (
  actor: 'Checkout' | 'Preview',
  tenant: { id: string; slug: string; name: string; },
): Identity => ({
  userId: actor.toLowerCase(),
  email: `${actor.toLowerCase()}@invalid.test`,
  name: actor,
  emailVerified: true,
  tenantAccess: 'none',
  tenantId: tenant.id,
  tenantSlug: tenant.slug,
  tenantName: tenant.name,
  staffRole: null,
  memberId: null,
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

const checkoutIdentity = async (c: Context<AppVars>, deps: AppDeps) => {
  if (c.get('impersonation') !== undefined) return null;
  if (!c.req.header('cookie') && !c.req.header('authorization') && c.get('actorAuth') === undefined) return null;
  const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
  if (user === null) return null;
  const identity = await resolveIdentity(user, {
    host: c.req.header('host') ?? '', tenantHeader: c.req.header(TENANT_HEADER) ?? null,
  }, deps);
  return identity.ok ? identity.value : null;
};

const checkoutStripeTerms = (settings: TenantSettings | null, language: Language | undefined) => {
  if (!settings?.termsUrl || !settings.privacyUrl) return undefined;
  const legal = { termsUrl: settings.termsUrl, privacyUrl: settings.privacyUrl };
  return { ...legal, termsAcceptanceMessage: directSalesLinkCopy(language ?? settings.defaultLanguage ?? 'en').termsAcceptanceMessage(legal) };
};

export const registerPublicRoutes = (app: Hono<AppVars>, deps: AppDeps): void => {
  registerDomainRoutingCheck(app, deps.domainProvisioner.provider === 'dns' ? deps.domainRoutingCheckSecret : undefined, deps.authTrustedProxyHeader);
  registerFurgonetkaWebhookReceiver(app, deps.furgonetkaWebhook, deps.authTrustedProxyHeader);
  registerPublicOAuth2Routes(app, deps);
  registerShipxWebhookReceiver(app, deps.shipxWebhook, deps.authTrustedProxyHeader);
  registerDirectSalesLinkRoutes(app, deps);
  registerPublicMetaCapiRoutes(app, deps);
  registerAccountEmailChangeConfirmRoute(app, deps);
  const attestation = { version: deps.appVersion, sha: deps.commitSha };

  registerManifestRoute(app, deps);
  registerCrawlerFiles(app, deps);

  app.get(API_PATHS.healthLive, () =>
    respond(ok({ status: 'ok' as const, ...attestation })),
  );

  app.get(API_PATHS.healthReady, async () => {
    if (!(await deps.health.pingDatabase())) return respond(err(unavailable('Database is not reachable')));
    const migrations = await deps.health.migrationCounts();
    if (migrations.applied === null && migrations.journal === 'unreadable') {
      return respond(err(unavailable(
        `The migration journal could not be read, so this release's ${String(migrations.expected)} migrations cannot be confirmed`,
      )));
    }
    if (migrations.applied === null) {
      return respond(err(unavailable(
        `Database migrations are behind this release: no migration journal yet, 0 of ${String(migrations.expected)} applied`,
      )));
    }
    if (migrations.applied < migrations.expected) {
      return respond(err(unavailable(
        `Database migrations are behind this release: ${String(migrations.applied)} of ${String(migrations.expected)} applied`,
      )));
    }
    if (!migrations.current) {
      return respond(err(unavailable(
        `Database migrations are behind this release: the journal holds ${String(migrations.applied)} rows but not this release's newest migration`,
      )));
    }
    return respond(ok({ status: 'ok' as const, database: 'up' as const, ...attestation }));
  });

  app.get(API_PATHS.health, async () =>
    respond(
      ok({
        status: 'ok' as const,
        ...attestation,
        database: (await deps.health.pingDatabase()) ? ('up' as const) : ('down' as const),
        ...deps.deploymentIdentity,
        ...(await deps.health.schemaStatus()),
        ksefValidator: await deps.ksefValidatorHealth(),
        instance: describeInstance(deps),
      }),
    ),
  );

  registerDeepHealthRoute(app, deps);

  registerOpenCors(app, API_PATHS.getPublicSurvey, 'GET');
  registerTenantScopedCors(app, API_PATHS.submitSurvey, deps);
  registerOpenCors(app, API_PATHS.publicOffer, 'GET');
  registerOpenCors(app, API_PATHS.getPublicSalesLink, 'GET');
  registerOpenCors(app, API_PATHS.publicNavigation, 'GET');
  registerOpenCors(app, API_PATHS.publicSurfaces, 'GET');
  registerOpenCors(app, API_PATHS.publicCourseStructure, 'GET');
  registerOpenCors(app, API_PATHS.publicSpaceFeed, 'GET');
  registerOpenCors(app, API_PATHS.publicSpaceThread, 'GET');
  registerOpenCors(app, API_PATHS.publicSpaceEvents, 'GET');
  registerOpenCors(app, API_PATHS.publicSpaceEvent, 'GET');
  registerOpenCors(app, API_PATHS.studentLesson, 'GET', API_PATHS.studentLessonNext);
  registerOpenCors(app, API_PATHS.studentLessonEditions, 'GET');
  registerOpenCors(app, API_PATHS.studentLessonEdition, 'GET');
  registerOpenCors(app, API_PATHS.publicPaymentConfig, 'GET');
  registerOpenCors(app, API_PATHS.publicCheckoutSessionStatus, 'GET');
  registerOpenCors(app, API_PATHS.couponCheckoutValidation, 'POST');
  registerOpenCors(app, API_PATHS.checkoutSession, 'POST');
  registerOpenCors(app, API_PATHS.authConfig, 'GET');
  registerTenantScopedCors(app, API_PATHS.authResolve, deps);

  app.get(API_PATHS.publicImageAsset, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    const result = await getPublicImageAssetUrl(
      tenant.value.tenant.id,
      { kind: c.req.param('kind'), file: c.req.param('file') },
      deps,
    );
    if (!result.ok) return respondPublic(result);
    const headers = publicHeaders();
    headers.set('location', result.value);
    headers.set('cache-control', 'public, max-age=300');
    return new Response(null, { status: 302, headers });
  });

  app.get(API_PATHS.publicOrderQr, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    if (deps.orderVerification === undefined || deps.renderQrPng === undefined) return respondPublic(err(notFound('Order not found')));
    const result = await getPublicOrderQr(tenant.value.tenant, c.req.param('token'), {
      ...deps, orderVerification: deps.orderVerification, renderQrPng: deps.renderQrPng,
    });
    if (!result.ok) return respondPublic(result);
    return new Response(new Uint8Array(result.value), {
      headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
    });
  });

  app.get(API_PATHS.publicOffer, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const query = publicOfferQuerySchema.safeParse(c.req.query());
    if (!query.success) return respondPublic(err(validation('Invalid offer query')));
    const productRef = query.data.productRef;
    const [allSalesLinks, publishedProducts] = await Promise.all([
      deps.salesLinkManagement === undefined || productRef !== undefined
        ? Promise.resolve([])
        : deps.salesLinkManagement.salesLinks.list(tenant.value.tenant.id),
      deps.products.listPublishedByTenant(tenant.value.tenant.id),
    ]);
    const listedLinks = allSalesLinks.filter((link) => link.listed && salesLinkAvailable(link, deps.clock.nowIso()));
    const linkVersions = listedLinks.map(({ id, revision, variantGroup, variantLabel, coverUrl }) => [id, revision, variantGroup, variantLabel, coverUrl]).sort();
    const linkVersion = linkVersions.length === 0 ? '' : `-${createHash('sha256').update(JSON.stringify(linkVersions)).digest('hex')}`;
    const listedProductIds = new Set(listedLinks.flatMap((link) => link.productIds));
    const stockProductIds = publishedProducts.filter((product) => isStandalonePurchasable(product) || listedProductIds.has(product.id)).map((product) => product.id);
    const stockLevels = stockProductIds.length === 0 ? [] : await deps.stock.listByProducts(tenant.value.tenant.id, stockProductIds);
    const stockVersion = stockLevels.length === 0 ? '' : `-${createHash('sha256').update(publicStockVersion(stockLevels)).digest('hex')}`;
    const etag = `W/"offer-${tenant.value.tenant.id}-${tenant.value.tenant.contentVersion}${productRef === undefined ? '' : `-${encodeURIComponent(productRef)}`}${linkVersion}${stockVersion}"`;
    if (c.req.header('if-none-match') === etag) {
      return respondNotModified(publicHeaders(etag));
    }

    const result = await getPublicOffer(tenant.value.tenant, {
      courses: deps.courses,
      products: deps.products,
      lessons: deps.lessons,
      prices: deps.prices,
      tenants: deps.tenants,
      definitions: deps.marketing?.definitions,
      documents: deps.marketing?.documents,
      stock: deps.stock,
    }, productRef, 'standalone', {
      prefetched: {
        tenantId: tenant.value.tenant.id,
        publishedProducts,
        stockLevels,
        stockProductIds: new Set(stockProductIds),
      },
    });
    if (!result.ok) return respondPublic(result, etag);
    const salesLinks = deps.salesLinkManagement === undefined || productRef !== undefined ? [] : await listPublicSalesLinks(tenant.value.tenant.id, deps.salesLinkManagement, listedLinks);
    const parsed = publicOfferOutputSchema.safeParse({ ...result.value, salesLinks });
    if (!parsed.success) return respondPublic(err(internal('Public offer response does not match the contract')), etag);
    return respondPublic(ok(parsed.data), etag);
  });

  app.get(API_PATHS.publicNavigation, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const etag = `W/"pubnav-${tenant.value.tenant.id}-${tenant.value.tenant.contentVersion}"`;
    if (c.req.header('if-none-match') === etag) {
      return respondNotModified(publicHeaders(etag));
    }

    const result = await getPublicNavigation(tenant.value.tenant, deps);
    if (!result.ok) return respondPublic(result, etag);
    const parsed = publicNavigationOutputSchema.safeParse({ navigation: result.value });
    if (!parsed.success) {
      return respondPublic(err(internal('Public navigation response does not match the contract')), etag);
    }
    return respondPublic(ok(parsed.data), etag);
  });

  app.get(API_PATHS.publicSurfaces, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const parsed = publicSurfacesOutputSchema.safeParse(await getPublicSurfaceMap(tenant.value, deps.surfaceOrigins, deps));
    if (!parsed.success) return respondPublic(err(internal('Public surface map does not match the contract')));
    return respond(ok(parsed.data), { cacheControl: PUBLIC_SURFACES_CACHE_CONTROL, headers: publicHeaders() });
  });

  app.get(API_PATHS.publicCourseStructure, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const course = await findPublicCourse(tenant.value.tenant, c.req.param('courseId'), deps);
    if (!course.ok) return respondPublic(course);

    const etag = `W/"pubcourse-v2-${tenant.value.tenant.id}-${entityTagText(course.value.id)}-${tenant.value.tenant.contentVersion}"`;
    if (c.req.header('if-none-match') === etag) {
      return respondNotModified(publicHeaders(etag));
    }

    const result = await getPublicCourseStructure(tenant.value.tenant, course.value.id, deps, course.value);
    if (!result.ok) return respondPublic(result);
    const parsed = courseStructureOutputSchema.safeParse({ structure: result.value });
    if (!parsed.success) {
      return respondPublic(err(internal('Public course structure response does not match the contract')), etag);
    }
    return respondPublic(ok(parsed.data), etag);
  });

  app.get(API_PATHS.publicSpaceFeed, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const limit = c.req.query('limit');
    const cursor = c.req.query('cursor');
    const result = await getPublicSpaceFeed(
      tenant.value.tenant,
      {
        spaceId: c.req.param('spaceId'),
        cursor: cursor === undefined ? undefined : storableParameter(cursor),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
      },
      deps,
    );
    if (!result.ok) return respondPublic(result);
    const parsed = spaceFeedOutputSchema.safeParse({ feed: result.value });
    return parsed.success
      ? respondPublic(ok(parsed.data))
      : respondPublic(err(internal('Public space feed response does not match the contract')));
  });

  app.get(API_PATHS.publicSpaceThread, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const result = await getPublicSpaceThread(
      tenant.value.tenant,
      { spaceId: c.req.param('spaceId'), postId: c.req.param('postId') },
      deps,
    );
    if (!result.ok) return respondPublic(result);
    const parsed = discussionOutputSchema.safeParse({ discussion: result.value });
    return parsed.success
      ? respondPublic(ok(parsed.data))
      : respondPublic(err(internal('Public space thread response does not match the contract')));
  });

  app.get(API_PATHS.publicSpaceEvents, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const limit = c.req.query('limit');
    const scope = c.req.query('scope');
    const result = await getPublicSpaceEvents(
      tenant.value.tenant,
      {
        spaceId: c.req.param('spaceId'),
        ...(scope === undefined ? {} : { scope }),
        cursor: c.req.query('cursor'),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
      },
      deps,
    );
    if (!result.ok) return respondPublic(result);
    const parsed = eventsListOutputSchema.safeParse(result.value);
    return parsed.success
      ? respondPublic(ok(parsed.data))
      : respondPublic(err(internal('Public space events response does not match the contract')));
  });

  app.get(API_PATHS.publicSpaceEvent, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const result = await getPublicSpaceEvent(
      tenant.value.tenant,
      { spaceId: c.req.param('spaceId'), eventId: c.req.param('eventId') },
      deps,
    );
    if (!result.ok) return respondPublic(result);
    const parsed = eventOutputSchema.safeParse({ event: result.value });
    return parsed.success
      ? respondPublic(ok(parsed.data))
      : respondPublic(err(internal('Public space event response does not match the contract')));
  });

  app.get(API_PATHS.getPublicSalesLink, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (tenant.value === null) return respondPublic(err(tenantNotFound()));
    if (deps.salesLinkManagement === undefined) return respondPublic(err(internal('Sales links are unavailable')));
    const currency = currencyParameterSchema.safeParse(c.req.queries('currency') ?? []);
    if (!currency.success) return respondPublic(err(validation('Invalid sales-link query')));
    const query = salesLinkContracts.getPublicSalesLink.input.safeParse({
      slug: c.req.param('slug') ?? '',
      variant: c.req.queries(SALES_LINK_VARIANT_PARAM) ?? [],
      ...(currency.data === undefined ? {} : { currency: currency.data }),
    });
    if (!query.success) return respondPublic(err(validation('Invalid sales-link query')));
    const result = await getPublicSalesLink(
      tenant.value.tenant.id,
      query.data.slug,
      deps.salesLinkManagement,
      parseSalesLinkVariantParams(query.data.variant ?? []),
      query.data.currency,
    );
    if (!result.ok) return respondPublic(result);
    const workspace = tenant.value.tenant;
    if (result.value.lines.length === 0) return respondPublic(err(internal('Offer context is unavailable')));
    const context = await getPublicOffer(workspace, {
      courses: deps.courses, products: deps.products, lessons: deps.lessons, prices: deps.prices, tenants: deps.tenants, definitions: deps.marketing?.definitions, documents: deps.marketing?.documents,
    }, result.value.lines.map((line) => line.productId), 'sales_link', { includePreviewLessons: false });
    if (!context.ok) return respondPublic(err(internal('Offer context is unavailable')));
    const productsById = new Map(context.value.products.map((product) => [product.id, product]));
    const consents = result.value.lines.flatMap(({ productId }) => productsById.get(productId)?.marketingConsents ?? []);
    const parsed = salesLinkContracts.getPublicSalesLink.output.safeParse({ ...result.value, tenant: { ...context.value.tenant, timezone: SALES_LINK_TIME_ZONE }, marketingConsents: consents.filter((consent, index) => consents.findIndex((item) => item.definitionId === consent.definitionId) === index) });
    return parsed.success ? respondPublic(ok(parsed.data)) : respondPublic(err(internal('Sales-link response does not match the contract')));
  });

  app.get(API_PATHS.getPublicSurvey, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (tenant.value === null) return respond(err(tenantNotFound()));
    if (deps.surveys === undefined) return respond(err(internal('Surveys are unavailable')));
    return respond(await getPublicSurvey(tenant.value.tenant.id, c.req.param('slug') ?? '', deps.surveys));
  });

  app.post(API_PATHS.submitSurvey, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (tenant.value === null) return respond(err(tenantNotFound()));
    if (deps.surveys === undefined) return respond(err(internal('Surveys are unavailable')));
    const body = z.record(z.unknown()).safeParse(await readJson(c.req.raw));
    if (!body.success) return respond(err(validation('Invalid survey response')));
    const parsed = surveyContracts.submitSurvey.input.safeParse({ ...body.data, slug: c.req.param('slug') });
    if (!parsed.success) return respond(err(validation('Invalid survey response')));
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    const member = user === null ? null : await deps.tenantAccess.findMember(tenant.value.tenant.id, user.userId);
    const memberId = member === null || member.deletedAt !== null || member.bannedAt !== null ? null : member.id;
    return respond(await submitSurvey(tenant.value.tenant.id, parsed.data.slug, parsed.data, memberId, deps.surveys));
  });

  const readerLesson = async (c: Context<AppVars>, mode: 'current' | 'list' | 'edition') => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));

    const actorAuth = c.get('actorAuth');
    const user = actorAuth?.user ?? await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    const identity = actorAuth === undefined
      ? await resolveIdentity(
        user,
        { host: c.req.header('host') ?? '', tenantHeader: c.req.header(TENANT_HEADER) ?? null },
        deps,
      )
      : ok(actorAuth.identity);
    const impersonation = c.get('impersonation');
    const impersonationIdentity = c.get('impersonationIdentity');
    let authenticated = false;
    let ctx: Parameters<typeof getPlayableLesson>[0] = {
      identity: anonymousIdentity('Preview', tenant.value.tenant),
      capabilities: capabilitiesForPrincipal('public'),
    };
    if (user !== null) {
      if (!identity.ok) {
        if (identity.error.code === 'internal' || identity.error.code === 'unavailable') {
          return respondPublic(identity);
        }
      } else if (identity.value.tenantAccess !== 'none') {
        authenticated = true;
        ctx = impersonation === undefined || impersonationIdentity === undefined
          ? { identity: identity.value }
          : { identity: impersonationIdentity, impersonation };
      }
    }
    const lessonId = c.req.param('lessonId') ?? '';
    if (mode === 'list') {
      const editions = await listLessonEditions(ctx, lessonId, deps);
      if (!editions.ok) return respondPublic(!authenticated && editions.error.code === 'forbidden' ? err(unauthorized()) : editions);
      return respondPublic(ok(lessonEditionsOutputSchema.parse(editions.value)));
    }
    const result = await getPlayableLesson(ctx, lessonId, deps, mode === 'edition' ? c.req.param('number') : undefined);
    if (!result.ok) {
      return respondPublic(!authenticated && result.error.code === 'forbidden'
        ? err(unauthorized())
        : result);
    }
    const parsed = studentLessonOutputSchema.safeParse({ lesson: result.value, authenticated });
    return parsed.success
      ? respondPublic(ok(parsed.data))
      : respondPublic(err(internal('Preview lesson response does not match the contract')));
  };
  app.get(API_PATHS.studentLessonEditions, (c) => readerLesson(c, 'list'));
  app.get(API_PATHS.studentLessonEdition, (c) => readerLesson(c, 'edition'));
  app.get(API_PATHS.studentLesson, async (c, next) => {
    if (c.req.path === API_PATHS.studentLessonNext) return next();
    return readerLesson(c, 'current');
  });

  app.get(API_PATHS.publicCheckoutSessionStatus, async (c) => {
    if ((c.req.queries('statusVersion')?.length ?? 0) > 1) return respondPublic(err(validation('Invalid checkout session id')));
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    const parsed = publicCheckoutSessionStatusInputSchema.safeParse(c.req.query());
    if (!parsed.success) return respondPublic(err(validation('Invalid checkout session id')));
    const status = await getCheckoutSessionStatus(tenant.value.tenant.id, parsed.data.session_id, deps, parsed.data.locale);
    if (status.ok && parsed.data.statusVersion === undefined) {
      const legacyStatus = { ...status.value };
      delete legacyStatus.mode;
      delete legacyStatus.purchaseKind;
      c.res = respondPublic({ ok: true, value: legacyStatus });
    } else {
      c.res = respondPublic(status);
    }
    c.header('cache-control', 'no-store');
    if (status.ok && status.value.status === 'paid' && status.value.mode === 'test') clearCheckoutTestModes(c, deps);
    return c.res;
  });

  app.get(API_PATHS.publicPaymentConfig, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    const identity = await checkoutIdentity(c, deps);
    const canTest = identity?.tenantId === tenant.value.tenant.id && identity.staffRole !== null;
    const testConfig = await getPaymentConfig(tenant.value.tenant.id, deps, 'test');
    const config = await getPaymentConfig(tenant.value.tenant.id, deps);
    const settings = await deps.tenants.findSettings(tenant.value.tenant.id);
    const staffTestEnabled = canTest && hasStripeTestSession(identity, getCookie(c, 'together_stripe_test'), deps);
    const markerBuyer = staffTestEnabled ? null : await checkoutTestMarkerBuyer(c, tenant.value.tenant.id, deps);
    const testEnabled = staffTestEnabled || markerBuyer !== null;
    const simulated = deps.devEndpoints.simulatedPayments && (!config.ok || !config.value.stripeConfigured);
    const slot = testEnabled || simulated ? 'sandbox' : 'production';
    const companyId = settings?.shippingRates?.some((rate) => rate.active && rate.furgonetka?.services[slot] !== undefined)
      ? await deps.furgonetkaCheckout?.company(tenant.value.tenant.id, slot) : null;
    const rates = publicShippingRates(settings?.shippingRates, companyId == null ? undefined : { slot, companyId });
    const mapDirectory = deps.furgonetkaCheckout?.map;
    const mapEligible = mapDirectory !== undefined && slot === 'production' && config.ok && config.value.stripeConfigured && !canTest
      && c.get('impersonation') === undefined && rates.some((rate) => rate.pickupPoint === 'furgonetka_point');
    const origin = mapEligible ? new URL(await resolveSurfaceOrigin(tenant.value.tenant, 'checkout', deps.surfaceOrigins)) : null;
    const map = origin !== null && origin.protocol === 'https:' && origin.host.toLowerCase() === c.req.header('host')?.toLowerCase()
      ? await mapDirectory?.(tenant.value.tenant.id, origin.origin) : null;
    const geowidgetToken = settings?.inpostGeowidgetToken ?? null;
    const geowidgetWithheld = geowidgetToken !== null && (canTest || testEnabled || c.get('impersonation') !== undefined);
    const domain = tenant.value.domain;
    const baseDomain = deps.baseDomain.toLowerCase();
    const analytics = (settings?.analyticsTagId || settings?.analyticsMetaPixelId) ? {
      cookieScope: domain?.kind === 'custom' && domain.verified &&
        domain.domain.toLowerCase() !== baseDomain && !domain.domain.toLowerCase().endsWith(`.${baseDomain}`)
        ? 'parent' as const : 'host' as const,
      tagId: settings.analyticsTagId ?? null,
      metaPixelId: settings.analyticsMetaPixelId ?? null,
      consentCookieName: settings.analyticsConsentCookieName ?? null,
      consentCookieValue: settings.analyticsConsentCookieValue ?? null,
      loadWithoutConsent: settings.analyticsLoadWithoutConsent ?? false,
    } : null;
    return respond(
      config.ok
        ? ok({ ...config.value, analytics, canTest,
          testConfigured: (canTest || markerBuyer !== null) && testConfig.ok && testConfig.value.stripeConfigured,
          testEnabled, testBuyerEmail: markerBuyer?.email ?? null, simulatedPaymentsEnabled: deps.devEndpoints.simulatedPayments,
          ...(testEnabled ? { stripePublishableKey: testConfig.ok ? testConfig.value.stripePublishableKey ?? null : null } : {}),
          checkoutReturnOrigins: await acceptedCheckoutReturnOrigins(tenant.value.tenant.id, settings, deps),
          shippingRates: rates, ...(map == null ? {} : { furgonetkaMap: map }),
          inpostGeowidgetToken: geowidgetWithheld ? null : geowidgetToken, inpostGeowidgetWithheld: geowidgetWithheld })
        : config,
      { cacheControl: 'private, no-store', headers: publicHeaders() },
    );
  });

  registerPublicParcelLockerRoutes(app, deps);
  registerCheckoutInlineRetireRoute(app, deps);
  registerCheckoutTestPurchaseRoute(app, deps);

  const checkoutRequestSelection = async (tenantId: string, body: unknown) => {
    if (!isCheckoutCartRequest(body)) {
      const parsed = checkoutSessionRequestSchema.safeParse(body);
      if (!parsed.success) return err(validation('Invalid checkout payload', parsed.error.flatten()));
      const invoiceRequest = resolveCheckoutInvoiceRequest(parsed.data);
      if (!invoiceRequest.ok) return invoiceRequest;
      const selection = await validateCheckoutSelection(tenantId, parsed.data, deps, { shipping: 'ignore' });
      return selection.ok ? ok({ input: parsed.data, selection: selection.value }) : selection;
    }
    const parsed = checkoutCartSessionRequestSchema.safeParse(body);
    if (!parsed.success) return err(validation('Invalid checkout payload', parsed.error.flatten()));
    const invoiceRequest = resolveCheckoutInvoiceRequest(parsed.data);
    if (!invoiceRequest.ok) return invoiceRequest;
    const selection = await validateCartSelection(tenantId, parsed.data, deps, { shipping: 'ignore' });
    return selection.ok ? ok({ input: parsed.data, selection: selection.value }) : selection;
  };

  const couponShippingForRequest = async (c: Context<AppVars>, tenantId: string, couponId: string) => {
    if (await stripeTestCheckoutIdentity(c, tenantId, deps) !== null || await checkoutTestMarkerBuyer(c, tenantId, deps) !== null) return [];
    const config = await getPaymentConfig(tenantId, deps);
    const simulated = deps.devEndpoints.simulatedPayments && (!config.ok || !config.value.stripeConfigured);
    return unlockedCheckoutShippingRates(tenantId, couponId, deps, simulated ? 'sandbox' : 'production');
  };

  const validateCartCouponRequest = async (tenantId: string, body: unknown, c: Context<AppVars>) => {
    const parsed = couponCartCheckoutValidationRequestSchema.safeParse(body);
    if (!parsed.success) return err(validation('Invalid coupon payload', parsed.error.flatten()));
    const selection = await validateCartSelection(tenantId, parsed.data, deps, { shipping: 'ignore' });
    if (!selection.ok) return selection;
    if (deps.coupons === undefined || deps.couponRedemptions === undefined || deps.priceHistory === undefined) {
      return err(internal('Coupon checkout is not configured'));
    }
    const result = await validateCartCoupon(tenantId, { code: parsed.data.couponCode, email: parsed.data.email }, selection.value, {
      coupons: deps.coupons, couponRedemptions: deps.couponRedemptions, priceHistory: deps.priceHistory, clock: deps.clock, payment: deps.payment,
    });
    const hasShippedProduct = selection.value.products?.some((product) => product.deliveryMethod === 'shipping') ?? selection.value.product.deliveryMethod === 'shipping';
    const unlockedShippingRates = result.ok && hasShippedProduct ? await couponShippingForRequest(c, tenantId, result.value.coupon.id) : [];
    return result.ok ? ok({ breakdown: result.value.breakdown, recurringDuration: result.value.coupon.recurringDuration,
      ...(unlockedShippingRates.length === 0 ? {} : { unlockedShippingRates }) }) : result;
  };

  app.post(API_PATHS.checkoutBillingLookup, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (tenant.value === null) return respondPublic(err(tenantNotFound()));
    const parsed = checkoutBillingLookupInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respondPublic(err(validation('Invalid billing lookup request')));
    const limit = await claimPublicBillingLookup(c, deps);
    const result = limit.ok ? await lookupCheckoutBilling({ ...parsed.data, tenantId: tenant.value.tenant.id, clientAddress: limit.value }, deps.billingLookup) : limit;
    if (result.ok) return respondPublic(result);
    const headers = publicHeaders();
    new Headers(retryAfterHeaders(result.error)).forEach((value, key) => headers.set(key, value));
    return respond(result, { cacheControl: 'no-store', headers });
  });

  app.post(API_PATHS.couponCheckoutValidation, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    const body: unknown = await readJson(c.req.raw);
    if (isCheckoutCartRequest(body)) return respondPublic(await validateCartCouponRequest(tenant.value.tenant.id, body, c));
    const parsed = couponCheckoutValidationRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondPublic(err(validation('Invalid coupon payload', parsed.error.flatten())));
    }
    const selection = await validateCheckoutSelection(tenant.value.tenant.id, parsed.data, deps, { shipping: 'ignore' });
    if (!selection.ok) return respondPublic(selection);
    if (
      deps.coupons === undefined ||
      deps.couponRedemptions === undefined ||
      deps.priceHistory === undefined
    ) {
      return respondPublic(err(internal('Coupon checkout is not configured')));
    }
    const price = selection.value.price;
    const pricing = checkoutProductPricing(selection.value);
    if (!pricing.ok) return respondPublic(pricing);
    const result = await validateCouponForCheckout(
      tenant.value.tenant.id,
      {
        code: parsed.data.couponCode,
        ...(parsed.data.email === undefined ? {} : { email: parsed.data.email }),
        productId: selection.value.product.id,
        priceId: price?.id ?? null,
        priceKind: price?.kind ?? 'one_time',
        amountCents: pricing.value.totalCents,
        ...(selection.value.productPrices === undefined ? {} : { productIds: selection.value.productPrices.map((selectedPrice) => selectedPrice.productId), products: selection.value.productPrices.map((selectedPrice) => ({ productId: selectedPrice.productId, priceId: selectedPrice.id, amountCents: selectedPrice.amountCents })) }),
        currency: selection.value.productPrices?.[0]?.currency ?? price?.currency ?? selection.value.product.currency,
      },
      {
        coupons: deps.coupons,
        redemptions: deps.couponRedemptions,
        priceHistory: deps.priceHistory,
        clock: deps.clock,
      },
    );
    const hasShippedProduct = selection.value.products?.some((product) => product.deliveryMethod === 'shipping') ?? selection.value.product.deliveryMethod === 'shipping';
    const unlockedShippingRates = result.ok && hasShippedProduct ? await couponShippingForRequest(c, tenant.value.tenant.id, result.value.coupon.id) : [];
    return respondPublic(
      result.ok
        ? ok({
          breakdown: result.value.breakdown,
          recurringDuration: result.value.coupon.recurringDuration,
          ...(unlockedShippingRates.length === 0 ? {} : { unlockedShippingRates }),
        })
        : result,
    );
  });

  app.post(API_PATHS.checkoutSession, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respondPublic(tenant);
    if (!tenant.value) return respondPublic(err(tenantNotFound()));
    const body: unknown = await readJson(c.req.raw);
    const request = await checkoutRequestSelection(tenant.value.tenant.id, body);
    if (!request.ok) return respondPublic(request);
    const localSelection = request.value.selection;
    const identity = localSelection.salesLinkId === undefined
      ? await checkoutIdentity(c, deps) : await stripeTestCheckoutIdentity(c, tenant.value.tenant.id, deps);
    const staffTestMode = identity?.tenantId === tenant.value.tenant.id &&
      hasStripeTestSession(identity, getCookie(c, 'together_stripe_test'), deps);
    const markerBuyer = staffTestMode ? null : await checkoutTestMarkerBuyer(c, tenant.value.tenant.id, deps);
    const testMode = staffTestMode || markerBuyer !== null;
    const testBuyerEmail = staffTestMode && identity !== null ? identity.email : markerBuyer?.email ?? null;
    const mode = testMode ? 'test' : 'live';
    const { expectedMode } = request.value.input;
    if (expectedMode !== undefined && expectedMode !== mode) return respondPublic(err(validation(CHECKOUT_MODE_CHANGED_MESSAGE)));
    const paymentSource = await checkoutPaymentSource(tenant.value.tenant.id, mode, deps);
    if (!paymentSource.ok) return respondPublic(paymentSource);
    const cart = isCheckoutCartRequest(body);
    const termsOnPage = 'termsOnPage' in request.value.input && request.value.input.termsOnPage === true;
    const stripeTerms = cart || termsOnPage ? undefined : checkoutStripeTerms(await deps.tenants.findSettings(tenant.value.tenant.id), request.value.input.language);
    const buyer = stripeTerms === undefined || testMode || request.value.input.email !== undefined ? null
      : localSelection.salesLinkId === undefined ? identity : await checkoutIdentity(c, deps);
    const input = buyer === null ? request.value.input : { ...request.value.input, email: buyer.email };
    const resolvedShipping = await withCheckoutShipping(tenant.value.tenant.id, localSelection, input.shipping, deps, testMode ? 'test' : 'live', input);
    if (!resolvedShipping.ok) return respondPublic(resolvedShipping);
    const selection = resolvedShipping.value;
    if (stripeTerms === undefined) {
      const consent = await validateTermsConsent(
        tenant.value.tenant.id,
        input.termsAccepted,
        deps.tenants,
        { requireLegalUrls: selection.salesLinkId !== undefined },
      );
      if (!consent.ok) return respondPublic(consent);
    }
    if (testMode) {
      const rejected = testCheckoutRejection(input, selection);
      if (rejected !== null) return respondPublic(err(rejected));
    }
    const testEmail = testBuyerEmail ?? input.email;
    const testMember = testBuyerEmail !== null ? await ensureMember(tenant.value.tenant.id, testBuyerEmail, deps) : null;
    if (testMember !== null && !testMember.ok) return respondPublic(testMember);
    const baseUrl = await resolveSurfaceOrigin(tenant.value.tenant, 'checkout', deps.surfaceOrigins);
    const checkoutConsentCaptureId = deps.ids.nextId();
    const captureConsent = !testMode || selection.salesLinkId !== undefined;
    if (captureConsent) {
      const legal = testMode ? await deps.tenants.findSettings(tenant.value.tenant.id) : null;
      const checkoutConsent = buildCheckoutConsentCapture(input, {
        ...(legal?.termsUrl == null ? {} : { termsUrl: legal.termsUrl }),
        ...(legal?.privacyUrl == null ? {} : { privacyUrl: legal.privacyUrl }),
        attachedDefinitionIds: [...new Set((selection.products ?? [selection.product]).flatMap((product) => product.checkoutConsentDefinitionIds ?? []))],
        collectedAt: deps.clock.nowIso(),
        confirmationBaseUrl: await marketingConfirmationBaseUrl(tenant.value.tenant, deps.surfaceOrigins),
        ...checkoutConsentEvidence(c, deps.authTrustedProxyHeader),
      });
      await deps.checkoutConsentCaptures.create(tenant.value.tenant.id, {
        id: checkoutConsentCaptureId,
        capture: checkoutConsent,
        createdAt: checkoutConsent.collectedAt,
      });
    }
    const session = await startCheckoutSession(
      tenant.value.tenant,
      baseUrl,
      testMode && testEmail !== undefined ? { ...input, email: testEmail } : input,
      selection,
      { ...deps, payment: buyerFacingPayment(deps.payment, deps.logger), paymentSource: paymentSource.value },
      captureConsent ? checkoutConsentCaptureId : undefined,
      testMember?.ok === true ? { mode: 'test', memberId: testMember.value.id } : undefined,
      stripeTerms,
    );
    if (
      session.ok &&
      session.value.free
    ) {
      const objectId = `free_${checkoutConsentCaptureId}`;
      const event: FreeCheckoutEvent = {
        id: `event_${objectId}`,
        type: 'checkout.session.completed',
        objectId,
        checkoutSession: {
          email: input.email ?? null,
          paymentStatus: 'no_payment_required',
          subscriptionId:
            selection.price?.kind === 'recurring' ? `subscription_${objectId}` : null,
          paymentIntentId: null,
          invoiceId: null,
          amountTotalCents: session.value.coupon?.finalCents ?? 0,
          discountTotalCents: session.value.coupon?.discountCents ?? 0,
          metadata: {
            tenantId: tenant.value.tenant.id,
            productId: selection.product.id,
            priceId: selection.price?.id ?? null,
            memberEmail: input.email ?? null,
            language: input.language ?? null,
            checkoutConsentCaptureId,
            couponCheckoutSessionId: session.value.couponCheckoutSessionId ?? null,
            checkoutSnapshotId: session.value.checkoutSnapshotId ?? null,
            salesLinkId: selection.salesLinkId ?? null,
          },
        },
      };
      const fulfilled = await fulfilFreeCheckout(tenant.value.tenant, event, {
        ...deps,
        fulfil: (fulfilTenant, fulfilEvent) => fulfillStripeWebhook(
          fulfilTenant,
          fulfilEvent,
          { ...deps, exposeMagicLinks: deps.devEndpoints.exposeMagicLinks },
          'simulated',
        ),
      });
      if (!fulfilled.ok) return respondPublic(fulfilled);
      if (session.value.url === undefined) return respondPublic(err(internal()));
      return respondPublic(ok({ ...session.value, url: `${session.value.url}&session_id=${encodeURIComponent(objectId)}` }));
    }
    if (!session.ok && stripeTerms !== undefined && isStripeTermsUrlMissing(session.error)) {
      deps.logger.warn(`[checkout] Stripe refused to collect the terms without a Dashboard terms URL; the page collects them instead tenant=${tenant.value.tenant.id} mode=${testMode ? 'test' : 'live'}`);
    }
    c.res = respondPublic(session);
    if (session.ok && testMode && session.value.clientSecret === undefined) clearCheckoutTestModes(c, deps);
    return c.res;
  });

  app.get(API_PATHS.authConfig, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    // The Google callback is pinned to APP_BASE_URL, so its session cookie never
    // reaches a custom host; offering the button there would dead-end the sign-in.
    const onCustomDomain = tenant.ok && tenant.value?.source === 'custom-domain';
    return respondPublic(
      ok({
        googleEnabled: deps.authConfig.googleEnabled && !onCustomDomain,
        googleClientId: onCustomDomain ? null : deps.authConfig.googleClientId,
        passkeysEnabled: true,
        totpEnabled: true,
        exposeMagicLinks: deps.devEndpoints.exposeMagicLinks,
      }),
    );
  });

  app.post(API_PATHS.authResolve, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = authResolveRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondPublic(err(validation('Invalid sign-in lookup payload', parsed.error.flatten())));
    }
    return respondPublic(resolveSignInMethods());
  });

  app.post(BETTER_AUTH_MAGIC_LINK_PATH, (c) =>
    withAuthDeliveryContext(
      c,
      deps,
      async ({ email, resolved, tenantId, baseUrl, language }) => {
        const branding = resolved
          ? await emailBranding(deps, resolved.tenant.id, baseUrl)
          : undefined;
        deps.auth.setMagicLinkDeliveryContext(email, {
          ...(tenantId === undefined ? {} : { tenantId }),
          ...(resolved ? { tenantName: resolved.tenant.name } : {}),
          language,
          mode: 'email',
          baseUrl,
          ...(branding === undefined ? {} : { branding }),
        });
      },
      (email) => { deps.auth.clearMagicLinkDeliveryContext(email); },
    ));

  app.post(BETTER_AUTH_PASSWORD_RESET_PATH, (c) =>
    withAuthDeliveryContext(
      c,
      deps,
      ({ email, tenantId, baseUrl, language }) => {
        deps.auth.setResetPasswordDeliveryContext(email, {
          ...(tenantId === undefined ? {} : { tenantId }),
          language,
          baseUrl,
        });
      },
      (email) => { deps.auth.clearResetPasswordDeliveryContext(email); },
    ));

  app.on('POST', [BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_EMAIL_VERIFICATION_PATH], (c) =>
    withAuthDeliveryContext(
      c,
      deps,
      ({ email, tenantId, baseUrl, language }) => {
        deps.auth.setEmailVerificationDeliveryContext(email, {
          ...(tenantId === undefined ? {} : { tenantId }),
          language,
          baseUrl,
        });
      },
      (email) => { deps.auth.clearEmailVerificationDeliveryContext(email); },
    ));

  app.on(['GET', 'POST'], BETTER_AUTH_API_PATH_PATTERN, (c) =>
    deps.auth.handler(withStorableQuery(trustedAuthRequest(c, c.req.raw, deps.authTrustedProxyHeader))),
  );

  registerPublicMarketingRoutes(app, deps);
  registerPublicMarketingSignupRoutes(app, deps);

  registerOrganizationStripeWebhookRoute(app, { ...deps, exposeMagicLinks: deps.devEndpoints.exposeMagicLinks });

  app.post(STRIPE_WEBHOOK_PATH_PATTERN, async (c) => {
    const tenantId = c.req.param('tenantId');
    const tenant = await deps.tenants.findById(tenantId);
    if (!tenant || tenant.status !== 'active') {
      deps.logger.error(
        `[stripe-webhook] ignored tenant=${tenantId} status=${tenant?.status ?? 'unknown'}`,
      );
      return respond(err(notFound()));
    }
    const mode = c.req.query('mode') === 'test' ? 'test' : 'live';
    const result = await routeWorkspaceStripeWebhook(tenant, {
      mode, payloadRaw: await c.req.text(), signatureHeader: c.req.header('stripe-signature') ?? '',
    }, { ...deps, exposeMagicLinks: deps.devEndpoints.exposeMagicLinks });
    return respond(result.ok ? result : err(plainInternalError(result.error, deps.logger, `[stripe-webhook] tenant=${tenant.id}`)));
  });

};
