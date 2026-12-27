import { createCheckoutInlineAttemptFake } from '#core/server/testing/checkout-inline-attempt-fake.js';
import { createCheckoutTestTokenFake } from '#core/server/testing/checkout-test-token-fake.js';
import { createObjectStorageFake, fakeStorageSecrets, type FakeObjectStorage } from '#core/server/testing/object-storage-fake.js';
import { orderedEmailTransports } from '#core/server/testing/email-transport-fake.js';
import { workspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { createSignInClientCrypto } from '#adapters/auth/sign-in-client-crypto.js';
import { createOAuth2Crypto } from '#adapters/auth/oauth2-crypto.js';
import { createInMemorySignInClientRepository } from '#core/server/testing/sign-in-client-fakes.js';
import { createAvatarImageProcessor } from '#adapters/storage/avatar-images.js';
import type { EmailOutboxEnqueueInput, EntityVersionRecord, ImportContentMutation, SalesLinkRepository, SurveyRepository, VatRegister } from '#core/server/index.js';
import { createPersonalisationSlots } from '#adapters/personalisation/slots.js';
import { vercelPersonalisationMaxBytes } from './vercel-downloads.js';
import { Hono } from 'hono';
import { registerPublicRoutes } from './public-app.js';
import { publicMarketingMessagesEn } from './public-marketing-pages.en.js';
import { publicMarketingMessagesPl } from './public-marketing-pages.pl.js';
import { registerInternalRoutes } from './internal-app.js';
import type { AppVars } from './app-vars.js';
import { marketingContactDeps } from '#core/server/testing/marketing-contact-fakes.js';
import { InMemoryMarketingSignupFormRepository } from '#core/server/testing/marketing-signup-fakes.js';
import { createAutoInvoiceJobFake } from '#core/server/testing/auto-invoice-job-fake.js';
import { createOrderRefundJobFake } from '#core/server/testing/order-refund-job-fake.js';
import { createFreeCheckoutFulfilmentFake } from '#core/server/testing/free-checkout-fulfilment-fake.js';
import { createOrderVatDecisionsFake } from '#core/server/testing/order-vat-decisions-fake.js';
import { unusedKeyDownloadRepositories } from '#core/server/testing/key-download-fakes.js';
import { createStockRepositoryFake } from '#core/server/testing/stock-fake.js';
import { serialCourseWriteFakeWithoutRollback } from '#core/server/testing/course-write-fake.js';
import { createPickupPointDirectoryFake, TEST_PICKUP_POINTS } from '#core/server/testing/pickup-point-fake.js';
import {
  changeProposalOwnerViewFakes,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
} from '#core/server/testing/change-proposal-fakes.js';
import { createOrganizationFakes } from '#core/server/testing/organization-fakes.js';
import { processMarketingSnsInbox } from '#core/server/usecases/marketing-sns-inbox.js';
import { readStoredMarketingSesEvents } from '#core/domain/marketing-sns-erasure.js';
import { paymentEventRejectedOutboxId } from '#core/domain/payment-event-rejection.js';
import { createInMemoryMarketingDelivery } from '#core/server/testing/marketing-delivery-fakes.js';
import { createHtmlToText } from '#adapters/email/html-to-text.js';
import { createFa3XsdValidator } from '#adapters/invoicing/fa3-validator.js';
import { createKsefInvoicePdf } from '#adapters/invoicing/ksef-pdf.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { createStripePaymentProvider } from '#adapters/payment/stripe.js';
import { createRecordedStripeProvider } from '#adapters/payment/stripe-testing.js';

import {
  API_PATHS,
  API_ROUTES,
  capabilitiesForPrincipal,
  courseStructureOutputSchema,
  deepHealthOutputSchema,
  envelopeSchema,
  healthOutputSchema,
  imageAssetUploadOutputSchema,
  invoicePreviewOutputSchema,
  LIST_LAYOUT_EXPECTED_USER_HEADER,
  MEMBER_ROUTE_PATHS,
  myProductsOutputSchema,
  ordersListOutputSchema,
  PLATFORM_SIGN_IN_CLIENT_ROUTES,
  salesLinkContracts,
  SHOP_ORDER_ROUTES,
  SCHEDULER_OPERATOR_SECRET_HEADER,
  SECRET_FINGERPRINT_READ_SECRET_HEADER,
  SIGN_IN_CLIENT_ACTIVATION_ROUTES,
  studentLessonOutputSchema,
  TENANT_HEADER,
  publicOfferOutputSchema,
  publicCheckoutSessionStatusOutputSchema,
  publicPaymentConfigOutputSchema,
} from '#core/contract/index.js';
import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';
import {
  BETTER_AUTH_DELETE_PASSKEY_PATH,
  BETTER_AUTH_EMAIL_VERIFICATION_PATH,
  BETTER_AUTH_MAGIC_LINK_PATH,
  BETTER_AUTH_PASSWORD_SIGN_IN_PATH,
  BETTER_AUTH_PASSWORD_RESET_PATH,
  BETTER_AUTH_SESSION_PATH,
  BETTER_AUTH_SIGN_OUT_PATH,
  BETTER_AUTH_SIGN_UP_PATH,
  BETTER_AUTH_VERIFY_PASSWORD_PATH,
} from '#adapters/auth/create-auth.js';
import { createManualDomainProvisioner } from '#adapters/domains/manual.js';
import { tenantDomainFixture, tenantDomainRepositoryStub } from '#core/server/testing/tenant-domain-fakes.js';
import { createInMemorySurfaceAssignmentRepository } from '#core/server/testing/surface-assignment-fakes.js';
import { NO_CUSTOM_DOMAIN, SURFACE_SCENARIOS, type SurfaceScenario } from '#core/server/testing/surface-origin-fakes.js';
import { canonicalTenantDomain, type SurfaceKey } from '#core/domain/surface-domain.js';
import { inMemoryChangeSettings } from '#core/server/testing/tenant-settings-fake.js';
import { htmlElements, htmlScripts, htmlStructuredData } from '#core/server/testing/html-document.js';
import { committedCaddyEdge } from '../../../config-regression/caddy-edge-emulator.js';
import { collectRuntimeRoutes } from '../../../scripts/generate-route-table.mjs';
import { readWebAuthPathConstants, readWebRouteSource } from '../../../scripts/web-route-source.mjs';
import type { AppDeps, MarketingAppDeps } from './composition.js';
import { makeErasureBackfillFixture } from '#core/server/testing/erasure-backfill-fakes.js';
import { selectDevEndpoints, selectDomainProvisioner, selectPlatformReset } from './composition.js';
import { buildApp } from './app.js';
import { forwardedPathNotFound } from './forwarded-paths.js';
import { DEEP_HEALTH_CACHE_TTL_MS } from './deep-health-route.js';
import type { Env } from './env.js';
import { directSalesLinkCopyEn } from './direct-sales-link-copy.en.js';
import { directSalesLinkCopyPl } from './direct-sales-link-copy.pl.js';
import { PUBLIC_ROUTE_MANIFEST, publicRouteManifestEntry } from './public-route-manifest.js';
import { ALL_METHOD_API_MOUNTS, ROUTES_REGISTERED_ONLY_WHEN_ENABLED } from './route-host-class.js';
import { selectPublicRateLimitPolicies } from './public-rate-limit.js';
import { selfAuthenticatingRouteManifestEntry } from './self-authenticating-route-manifest.js';
import {
  CHECKOUT_MODE_CHANGED_MESSAGE,
  INVOICE_BILLING_DETAILS_INCOMPLETE,
  appError,
  err,
  emailEventSchema,
  listLayoutSchema,
  orderListItemSchema,
  salesLinkSchema,
  couponSchema,
  tenantSettingsSchema,
  type CheckoutSnapshot,
  type CouponCheckoutSession,
  memberSchema,
  forbidden,
  impersonationCookieName,
  integrationNotConfigured,
  integrationUnavailable,
  stripeTermsUrlMissing,
  internal,
  MAGIC_LINK_LANGUAGE_HEADER,
  notFound,
  ok,
  rateLimited,
  validation,
  type Survey,
  type Course,
  type CourseLesson,
  type CourseModule,
  type ImpersonationSession,
  type ImportAuditEvent,
  type TenantAuditEventInput,
  type BillingData,
  type EmailSendProjection,
  type Invoice,
  type Member,
  type Membership,
  type LessonAttachment,
  type Notification,
  type Order,
  type Post,
  type Product,
  type ProductPrice,
  type ProductDownloadAsset,
  type ProductGrant,
  type Space,
  type SpaceEvent,
  type StorageConfiguration,
  type StorageCorsCacheEntry,
  type Tenant,
  type TenantApiKey,
  type TenantDomain,
  type TenantRedirect,
  type TenantSesSettings,
  type TermsConsent,
  type TenantApiKeyScope,
  type SalesLink,
} from '#core/domain/index.js';
import {
  orderVatDecisionSchema,
} from '#core/domain/cross-border-vat.js';
import {
  authorize,
  CHECKOUT_TEST_TOKEN_REFUSAL,
  CHECKOUT_TEST_TOKEN_SHARED_HOST,
  dispatchAutoInvoiceJobs,
  invalidateSurfaceOrigins,
  type CheckoutConsentJob,
  type PaymentWebhookEvent,
  type SmokeTenantReseedPort,
  type StoredEntityVersion,
  type LockedInvoiceOrder,
} from '#core/server/index.js';
import { authenticateMarketingApiKey } from './marketing-routes.js';
import {
  FakeEmailHmac,
  FakeScheduler,
  FakeSesMarketingSender,
  FakeSnsVerifier,
  InMemoryAutomationIdempotencyRepository,
  InMemoryCampaignRepository,
  InMemoryCampaignSendRepository,
  InMemoryConsentConfirmationTokenRepository,
  changeConsentDefinition,
  InMemoryConsentDefinitionRepository,
  InMemoryEmailLayoutRepository,
  InMemoryEmailEventRepository,
  InMemoryEmailOutboxRepository,
  InMemoryMarketingAudienceRepository,
  InMemoryMarketingConsentRepository,
  InMemorySchedulerRunRepository,
  InMemoryMarketingThrottleRepository,
  InMemorySuppressionRepository,
  InMemorySnsWebhookDeliveryRepository,
  InMemoryTenantSesSettingsRepository,
  InMemoryUnsubscribeTokenRepository,
} from '#core/server/testing/marketing-fakes.js';
import { createStripeWebhookSourceFake, unlinkedWorkspaceInvoicingSources, unlinkedWorkspacePaymentSources, withWorkspaceOnlyResolver, workspaceInvoicingConfigReader, workspaceOnlyConfigSources, workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';
import { unlinkedWorkspaceShippingSources } from '#core/server/testing/shipx-fakes.js';
import { unconfiguredOrganizationStorage, unlinkedWorkspaceStorageSources } from '#core/server/testing/storage-source-fake.js';
import type { AppError, PublicDmMessage, Result, TenantSettings } from '#core/domain/index.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { StorefrontSetting } from '#core/domain/storefront-setting.js';
import { surfacePathOwner, type BuiltinStorefrontSwitch } from '#core/domain/surface-path.js';
import { EMAIL_CHANGE_CONFIRM_PATH, HOSTED_CART_PATH } from '#core/domain/index.js';
import { CHECKOUT_RETURN_PARAM, checkoutReturnLink, resolveHostedCheckoutReturnUrl } from '#core/domain/checkout-return.js';
import { readStoredStorefrontCart, storedStorefrontCart, storefrontCartStockReturn, STOREFRONT_CART_HANDOFF_STORAGE_KEY, STOREFRONT_CART_STORAGE_KEY } from '#core/domain/storefront-cart-lines.js';
import { formatDirectSalesLinkMoney } from './direct-sales-link-money.js';
import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { storefrontDocumentRenderer } from './storefront-documents.js';
import type { StorefrontDocumentRenderer } from './surface-document-guard.js';
import type * as coreServer from '#core/server/index.js';

const dmSend = vi.hoisted(() => {
  const state: { answer: Result<PublicDmMessage, AppError> | null } = { answer: null };
  return state;
});

vi.mock('#core/server/index.js', async (importOriginal) => {
  const original = await importOriginal<typeof coreServer>();
  return {
    ...original,
    sendDmMessage: async (...args: Parameters<typeof original.sendDmMessage>) =>
      dmSend.answer ?? original.sendDmMessage(...args),
  };
});

const parseCsp = (response: Response): Map<string, Set<string>> => {
  const directives = new Map<string, Set<string>>();
  for (const directive of (response.headers.get('content-security-policy') ?? '').split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/u);
    if (name) directives.set(name, new Set(sources));
  }
  return directives;
};

const stripeCspOrigins = ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://api.stripe.com', 'https://hooks.stripe.com'];

const scriptNonce = (directives: Map<string, Set<string>>): string => {
  const nonces = [...(directives.get('script-src') ?? [])].filter((source) => /^'nonce-[^']+'$/u.test(source));
  expect(nonces).toHaveLength(1);
  return nonces[0] ?? '';
};

const acme: Tenant = {
  id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 4,
};
const globex: Tenant = {
  id: 't-globex', slug: 'globex', name: 'Globex', status: 'active', plan: 'hosted_pro', contentVersion: 2,
};

const product = (input: {
  id: string;
  tenantId: string;
  title: string;
  published: boolean;
}): Product => ({
  id: input.id,
  tenantId: input.tenantId,
  type: 'course',
  slug: input.id,
  title: input.title,
  description: '',
  coverUrl: null,
  priceCents: 1000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: input.published,
  accessItems: [],
  legacyId: null,
  createdAt: '1998-07-12T00:00:00.000Z',
});

const readOnlyImportUsers = (repository: AppDeps['importUsers']): AppDeps['importUsersReader'] => ({
  findAuthUserByEmail: repository.findAuthUserByEmail,
  findMemberById: repository.findMemberById,
  findMemberByEmail: repository.findMemberByEmail,
  findGrantById: repository.findGrantById,
  findGrantByPair: repository.findGrantByPair,
  findProgressById: repository.findProgressById,
  findProgressByPair: repository.findProgressByPair,
});

const activationRoutes = [
  ...Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES),
  ...Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES),
];
const routeLabel = ({ method, path }: { method: string; path: string }) => `${method} ${path}`;
const activationRouteLabels = new Set(activationRoutes.map(routeLabel));
const dormantActivationError = { ok: false, error: { code: 'not_found', message: 'OAuth endpoint not found' } };

const LOCAL_SURFACE_ROUTING = { appBaseUrl: 'http://localhost:48730', baseDomain: 'localhost', singleTenantMode: false };
const LOCAL_ACME_HOST = 'acme.localhost:48730';
const surfaceOriginIn = (scenario: SurfaceScenario, surface: SurfaceKey): string =>
  scenario === NO_CUSTOM_DOMAIN ? `http://${LOCAL_ACME_HOST}` : `https://${scenario.host(surface, LOCAL_ACME_HOST)}`;
const surfaceHostIn = (scenario: SurfaceScenario, surface: SurfaceKey): string => new URL(surfaceOriginIn(scenario, surface)).host;

const deps = (input: {
  oidcProvider?: Env['OIDC_PROVIDER'];
  tenants?: Tenant[];
  domains?: TenantDomain[];
  products?: Product[];
  lessons?: CourseLesson[];
  getAuthenticatedUser?: AppDeps['authPort']['getAuthenticatedUser'];
  authenticated?: boolean;
  databaseUp?: boolean;
  schemaStatus?: Awaited<ReturnType<AppDeps['health']['schemaStatus']>>;
  migrationCounts?: Awaited<ReturnType<AppDeps['health']['migrationCounts']>>;
  dispatchEmails?: AppDeps['dispatchEmails'];
  dispatchAutoInvoices?: AppDeps['dispatchAutoInvoices'];
  dispatchOrderRefundJobs?: AppDeps['dispatchOrderRefundJobs'];
  dispatchFreeCheckoutFulfilments?: AppDeps['dispatchFreeCheckoutFulfilments'];
  pushDevices?: AppDeps['pushDevices'];
  pushSender?: AppDeps['pushSender'];
  checkTenantDomains?: AppDeps['checkTenantDomains'];
  sanitizeStagingSecrets?: AppDeps['sanitizeStagingSecrets'];
  autoInvoiceJobs?: Parameters<Parameters<AppDeps['paymentTransaction']['run']>[0]>[0]['autoInvoiceJobs'];
  paymentRefunds?: AppDeps['paymentRefunds'];
  rateLimitBuckets?: AppDeps['rateLimitBuckets'];
  logger?: AppDeps['logger'];
  accountSecurity?: { hasPassword: boolean; twoFactorEnabled: boolean };
  members?: Member[];
  surfaces?: SurfaceScenario;
  surfaceAssignments?: Array<SurfaceAssignment & { tenantId: string }>;
  checkoutTestTokens?: ReturnType<typeof createCheckoutTestTokenFake>;
  singleTenantMode?: boolean;
} = {}): AppDeps => {
  const tenants = input.tenants ?? [acme, globex];
  const findSettings: AppDeps['tenants']['findSettings'] = async (tenantId) =>
    tenants.some((tenant) => tenant.id === tenantId) ? {
      name: tenants.find((tenant) => tenant.id === tenantId)?.name ?? '',
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, logoUrl: null, logoDarkUrl: null,
      accentColor: null,
      accentLight: null, faviconUrl: null, ogTitle: null, ogDescription: null,
      ogImageUrl: null, supportEmail: null, supportUrl: null, termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
    } : null;
  const domains = input.domains ?? [];
  const products = input.products ?? [
    product({ id: 'acme-published', tenantId: 't-acme', title: 'Acme Published', published: true }),
    product({ id: 'acme-draft', tenantId: 't-acme', title: 'Acme Draft', published: false }),
    product({ id: 'globex-published', tenantId: 't-globex', title: 'Globex Published', published: true }),
  ];
  const memberships: Membership[] = [];
  const members: Member[] = input.members ?? [];
  const checkoutConsentCaptures = new Map<string, Parameters<AppDeps['checkoutConsentCaptures']['create']>[1]>();
  let nextId = 0;
  const changeProposalStore = createChangeProposalStoreFake();
  const checkoutTestTokens = input.checkoutTestTokens ?? createCheckoutTestTokenFake();
  const surfaceRouting = { ...LOCAL_SURFACE_ROUTING, singleTenantMode: input.singleTenantMode ?? false };
  const scenarioOrigins = input.surfaces?.origins(acme.id, surfaceRouting);
  const allDomains = async () => [...domains, ...await scenarioOrigins?.tenantDomains.listByTenant(acme.id) ?? []];
  const tenantDomains = tenantDomainRepositoryStub({
    findByDomain: async (domain) => (await allDomains()).find((candidate) => candidate.domain === domain && candidate.verified) ?? null,
    findAnyByDomain: async (domain) => (await allDomains()).find((candidate) => candidate.domain === domain) ?? null,
    listVerifiedDomains: async () => (await allDomains()).filter((candidate) => candidate.verified),
    listByTenant: async (tenantId) => (await allDomains()).filter((candidate) => candidate.tenantId === tenantId),
  });
  const explicitAssignments = input.surfaceAssignments;
  const surfaceAssignments = createInMemorySurfaceAssignmentRepository(domains, new Map(tenants.flatMap((tenant) => {
    if (explicitAssignments !== undefined) {
      return [[tenant.id, explicitAssignments.filter((entry) => entry.tenantId === tenant.id).map(({ role, domainId }) => ({ role, domainId }))]];
    }
    const main = canonicalTenantDomain(domains.filter((domain) => domain.tenantId === tenant.id));
    return main === null ? [] : [[tenant.id, [{ role: 'main' as const, domainId: main.id }]]];
  })));
  const appDeps: AppDeps = {
    paymentSource: workspaceOnlyPaymentSource,
    workspacePaymentSources: unlinkedWorkspacePaymentSources,
    workspaceEmailSources: {
      read: async () => ({
        organization: null,
        source: 'workspace',
        settings: null,
        organizationSecrets: {},
        claimedSenderIdentities: [],
        verifiedWorkspaceDomains: [],
      }),
      readInOrganization: async () => null,
      change: async () => ({ status: 'unchanged' }),
    },
    workspaceInvoicingSources: unlinkedWorkspaceInvoicingSources,
    workspaceShippingSources: unlinkedWorkspaceShippingSources,
    workspaceStorageSources: unlinkedWorkspaceStorageSources,
    organizationStorage: unconfiguredOrganizationStorage,
    workspaceFurgonetkaSources: { change: async () => ({ status: 'unchanged' }) },
    configSources: {
      ...workspaceOnlyConfigSources,
      readInvoicing: (tenantId) => workspaceInvoicingConfigReader({
        tenants: { findSettings: (id) => appDeps.tenants.findSettings(id) },
        tenantSecrets: { findByKey: (id, key) => appDeps.tenantSecrets.findByKey(id, key) },
      }).readInvoicing(tenantId),
    },
    stripeWebhookSource: createStripeWebhookSourceFake(() => appDeps),
    telemetry: { recordAppError: vi.fn() },
    auth: {
      handler: async () => new Response(null, { status: 404 }),
      setMagicLinkDeliveryContext: () => undefined,
      clearMagicLinkDeliveryContext: () => undefined,
      setResetPasswordDeliveryContext: () => undefined,
      clearResetPasswordDeliveryContext: () => undefined,
      setEmailVerificationDeliveryContext: () => undefined,
      clearEmailVerificationDeliveryContext: () => undefined,
      flushAuthEmails: async () => undefined,
    },
    authPort: {
      getAuthenticatedUser: input.getAuthenticatedUser ?? (async () => {
        if (!input.authenticated) throw new Error('Public route must not authenticate');
        return null;
      }),
      listSessions: async () => [],
      revokeSessions: async () => undefined,
      findUserByEmail: async () => null,
      initialize: async () => undefined,
      ensureUser: async () => ({ userId: 'user-id', created: true }),
      requestMagicLink: async () => undefined,
      createEnrollmentMagicLink: async () => ({ url: 'https://example.com/magic' }),
    },
    members: {
      findById: async (tenantId, id) => members.find((member) => member.tenantId === tenantId && member.id === id) ?? null,
      findByEmail: async (_tenantId, email) => members.find((member) => member.email === email) ?? null,
      listWithProductIds: async () => [],
      create: async () => undefined,
      updateEmail: async () => null,
      updateLanguage: async () => null,
      updateVideoAutoplay: async () => null,
      updateDisplayName: async () => null,
      updateDmOptOut: async () => null,
      setBanned: async () => null,
    },
    memberEvents: {
      append: async () => undefined,
      listForMember: async () => [],
    },
    memberErasure: {
      pseudonymize: async () => null,
    },
    reports: {
      open: async () => null,
      findById: async () => null,
      listByStatus: async () => ({ reports: [], nextCursor: null }),
      countOpenByPost: async () => new Map(),
      countOpen: async () => 0,
      resolve: async () => null,
      resolveAllForPost: async () => 0,
    },
    erasureRequests: {
      create: async () => 'created',
      findOpenForMember: async () => null,
      findLatestForMember: async () => null,
      list: async () => [],
      resolve: async () => null,
    },
    grants: {
      findById: async () => null,
      findGrant: async () => null,
      createGrant: async () => true,
      setGrantWindow: async () => null,
      revokeGrant: async () => null,
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    downloadCopies: { create: async () => true, list: async () => [] },
    downloadCopyOrders: { findLatestPaidOrderId: async () => null },
    downloadPersonaliser: { personalise: async () => err(validation('Unsupported test file')) },
    downloadCopyCrypto: { identifier: () => 'copy_AAAAAAAAAAAAAAAAAAAAAAAAAA', hash: () => 'a'.repeat(64) },
    personalisationMaxBytes: 20 * 1024 * 1024,
    personalisationSlots: createPersonalisationSlots(),
    downloadAssets: {
      create: async () => undefined,
      findById: async () => null,
      listByProduct: async () => [],
      listReadyByProduct: async () => [],
      markReady: async () => null,
      delete: async () => false,
    },
    prices: {
      listByProduct: async () => [],
      listActiveByProducts: async () => [],
      findById: async () => null,
      create: async () => undefined,
      setActive: async () => null,
    },
    orders: {
      completeTestCheckout: async () => null,
      create: async () => undefined,
      list: async () => ({ orders: [], total: 0 }),
      listForMember: async () => [],
      revenueSince: async () => [],
      countSince: async () => 0,
      listPaidWithoutGrant: async () => [],
    },
    stripeWebhookOwnership: { hasForeignOwner: async () => false },
    paymentRefunds: input.paymentRefunds ?? {
      findOrderByProviderObjectIds: async () => null,
      findLatestSubscriptionOrder: async () => null,
      listAccessRetainingOrdersForMemberProduct: async () => [],
      markOrderRefunded: async () => null,
      markOrderPartiallyRefunded: async () => null,
      markOrderPaid: async () => null,
      hasOtherFailedSubscriptionInvoice: async () => false,
      attachPaymentReferences: async () => undefined,
      revokeTransferredAccess: async () => 0,
    },
    subscriptions: {
      findById: async () => null,
      findByProviderSubscriptionId: async () => null,
      listKnownProviderSubscriptionIds: async () => [],
      listForMember: async () => [],
      create: async () => undefined,
      update: async () => null,
      countActive: async () => 0,
    },
    tenantApiKeys: {
      listByTenant: async () => [],
      create: async () => undefined,
      findActiveByHash: async () => null,
      revoke: async () => null,
    },
    importAuditEvents: {
      append: async () => undefined,
      findLatestByImportKey: async () => null,
      listByApiKey: async () => ({ events: [], nextCursor: null }),
    },
    shopManagementKeyEvents: {
      record: async () => undefined,
      list: async () => ({ events: [], nextCursor: null }),
    },
    signInClients: createInMemorySignInClientRepository().repo,
    signInClientHosts: new Map(),
    signInClientCrypto: createSignInClientCrypto(),
    signInClientActivation: {
      providerEnabled: input.oidcProvider === 'enabled',
      signInClientActivation: {
        findActivationTenant: async () => null,
        listPendingActivation: async () => [],
        requestActivation: async () => err('client_not_found'),
        checkActivation: async () => err('client_not_found'),
        attestHost: async () => err('client_not_found'),
        approveActivation: async () => err('client_not_found'),
        rejectActivation: async () => err('client_not_found'),
      },
      signInClientHosts: new Map(), hostControlResolver: { resolveTxt: async () => [] }, hostChallengeCrypto: createOAuth2Crypto(),
      clock: { nowIso: () => '2026-12-11T12:00:00.000Z' }, ids: { nextId: () => 'activation-fixture-id' },
      ownerEmails: [], environment: 'test', attestationEnabled: false, selfApprovalClientIds: new Set(),
    },
    sessionAuthentication: { read: async () => null },
    shopManagementKeys: {
      listByTenant: async () => [],
      create: async () => undefined,
      findByHash: async () => null,
      revoke: async () => null,
      purge: async () => 0,
    },
    shopManagementKeyRateLimits: {
      claim: async () => true,
      release: async () => undefined,
    },
    applicationKeys: {
      listByTenant: async () => [],
      create: async () => undefined,
      findByHash: async () => null,
      revoke: async () => null,
    },
    applicationKeyRateLimits: {
      claim: async () => true,
      release: async () => undefined,
    },
    entitlementSubjects: {
      readInSnapshot: (read) => read({
        findAccountByEmail: async () => null,
        findAccountById: async () => null,
        findMemberByUser: async () => null,
        findMemberById: async () => null,
        hasSignedIn: async () => false,
        listActiveGrants: async () => [],
        listSubscriptions: async () => [],
      }),
    },
    changeProposals: changeProposalStore.repository,
    changeProposalEvents: changeProposalStore.events,
    changeProposalGroups: changeProposalStore.groups,
    changeProposalTransaction: createChangeProposalTransactionFake(emptyCatalogState(), changeProposalStore),
    quarantinedImages: createQuarantinedImagesFake(emptyCatalogState(), changeProposalStore).repository,
    purchaseSmoke: {
      hasCheckout: async () => false,
      recordAppliedEvent: async () => undefined,
      findRun: async () => null,
      countSince: async () => 0,
      create: async () => undefined,
      result: async () => null,
    },
    purchaseSmokeTransaction: { run: async () => { throw new Error('No route in this suite starts a purchase smoke checkout'); } },
    memberEmailReassignment: { run: async () => { throw new Error('No route in this suite reassigns a member email'); } },
    ...changeProposalOwnerViewFakes(emptyCatalogState()),
    ...unusedKeyDownloadRepositories(),
    shopCourseCatalog: {
      listCourses: async () => [], findCourse: async () => null, modulesOfCourses: async () => [], listModules: async () => [],
      listLessons: async () => [], findLesson: async () => null, existingCourseIds: async () => [], existingLessonIds: async () => [],
    },
    shopCouponCatalog: { listCoupons: async () => [], findCoupon: async () => null },
    changeProposalOwnerNotifier: createUnreadNotificationsFake().changeProposalOwnerNotifier,
    importContent: {
      commit: async () => 'saved',
    },
    importUsersReader: {
      findAuthUserByEmail: async () => null,
      findMemberById: async () => null,
      findMemberByEmail: async () => null,
      findGrantById: async () => null,
      findGrantByPair: async () => null,
      findProgressById: async () => null,
      findProgressByPair: async () => null,
    },
    importUsers: {
      findAuthUserByEmail: async () => null,
      findMemberById: async () => null,
      findMemberByEmail: async () => null,
      findGrantById: async () => null,
      findGrantByPair: async () => null,
      findProgressById: async () => null,
      findProgressByPair: async () => null,
      commit: async () => 'saved',
    },
    contentHash: {
      sha256: () => 'a'.repeat(64),
    },
    activityReports: {
      activitySummary: async () => ({ days: [], totals: { membersTotal: 0, membersActive: 0 } }),
      memberActivity: async () => ({ members: [], nextCursor: null }),
    },
    apiKeyRateLimits: {
      claim: async () => true,
      release: async () => undefined,
    },
    rateLimitBuckets: input.rateLimitBuckets ?? {
      claim: async () => true,
      purgeExpired: async () => 0,
    },
    publicRateLimitPolicies: selectPublicRateLimitPolicies({}),
    m2mTransactionalRateLimits: { perMinute: 60, perDay: 5000 },
    importDailyMemberRecordLimit: 10_000,
    importDailyRecordLimit: 20_000,
    importHourlyValidationRecordLimit: 50_000,
    apiKeyCrypto: {
      generateSecret: () => 'secret',
      hash: (secret) => `hash:${secret}`,
    },
    impersonations: {
      open: async () => undefined,
      findById: async () => null,
      end: async () => null,
      endLapsed: async () => 0,
      listLapsedTenantIds: async () => [],
    },
    team: { list: async () => [], findOrganizationStaff: async () => null, inviteAdmin: async () => true, removeAdmin: async () => true, revokeInvitation: async () => true, activateInvitation: async () => true },
    auditEvents: {
      list: async () => ({ events: [], nextCursor: null }),
      record: async () => undefined,
    },
    ...createOrganizationFakes().repositories,
    impersonationTokens: {
      issue: (sessionId) => ({ token: `token:${sessionId}`, tokenHash: `hash:${sessionId}` }),
      verify: (token) => token.startsWith('token:')
        ? { sessionId: token.slice('token:'.length), tokenHash: `hash:${token.slice('token:'.length)}` }
        : null,
    },
    secureCookies: false,
    tenantSecrets: {
      listByTenant: async () => [],
      findByKey: async () => null,
      upsert: async (_tenantId, secret) => secret,
      upsertMany: async (_tenantId, secrets) => [...secrets],
      delete: async () => false,
    },
    secretCrypto: {
      encrypt: () => ({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }),
      decrypt: () => ok('plaintext'),
    },
    secretResolver: {
      resolve: async () => ok('plaintext'),
    },
    payment: {
      test: async () => ok({ code: 'payment.available', message: 'Payment is available.' }),
      createCheckoutSession: async () => ok({ url: 'https://checkout.local/cs', sessionId: 'cs' }),
      expireCheckoutSession: async () => ok({ expired: true }),
      cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
      verifyWebhookEvent: async () => ok({ id: 'evt', type: 'test', objectId: null, checkoutSession: null }),
    },
    invoices: {
      findById: async () => null,
      findCurrentByOrder: async () => null,
      findLatestRequestedEvent: async () => null,
      create: async () => true,
      claimRetry: async () => true,
      update: async () => null,
      appendEvent: async () => undefined,
    },
    invoicing: {
      issueInvoice: async () =>
        ok({
          providerInvoiceId: 'fake-1',
          invoiceNumber: 'FV/1',
          status: 'issued',
        }),
      getInvoiceStatus: async () => ok('issued'),
      downloadInvoice: async () => ok({
        content: new TextEncoder().encode('%PDF-1.7'),
        contentType: 'application/pdf',
      }),
      testConnection: async () => ok({ diagnostic: 'Fake invoicing is available.' }),
    },
    checkoutConsentCaptures: {
      create: async (_tenantId, capture) => {
        checkoutConsentCaptures.set(capture.id, structuredClone(capture));
      },
      findById: async (_tenantId, id) =>
        structuredClone(checkoutConsentCaptures.get(id)?.capture ?? null),
    },
    videoLibrary: {
      listVideos: async () => ok({ videos: [], totalItems: 0 }),
    },
    bunnyTokenSigner: {
      signEmbedToken: ({ videoId, expires }) => `${videoId}-${expires}`,
      signHlsPlaylistUrl: ({ cdnHostname, videoId, expires }) =>
        `https://${cdnHostname}/${videoId}/playlist.m3u8?expires=${expires}`,
    },
    playbackTokenTtlSeconds: 21_600,
    storage: {
      putObject: async () => ok(undefined),
      list: async () => ok({ objects: [], continuationToken: null }),
      getObject: async () => ok(new Uint8Array()),
      objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
      probe: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
      copyObject: () => Promise.reject(new Error('copyObject is not used here')),
      digestObject: () => Promise.reject(new Error('digestObject is not used here')),
      probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
      presignPut: (input) => ok(input.url),
      presignGet: (input) => ok(input.url),
      delete: async () => ok({ deleted: true }),
      head: async () => ok({ sizeBytes: 1 }),
      healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
    },
    storageCorsCache: {
      read: async () => null,
      write: async () => undefined,
    },
    processedPaymentEvents: {
      claim: async () => 'claimed',
      finalize: async () => undefined,
      release: async () => undefined,
    },
    paymentEventRejections: {
      recordSourceRefusal: async () => undefined,
      record: async (tenantId, { seenAt, ...rejection }) => ({ tenantId, ...rejection, firstSeenAt: seenAt, lastSeenAt: seenAt, attempts: 1, resolvedAt: null }),
      resolve: async () => undefined,
      listUnresolved: async () => [],
    },
    listLayouts: {
      get: async () => null,
      put: async () => undefined,
      delete: async () => undefined,
    },
    pushDevices: input.pushDevices ?? {
      register: async () => 'registered' as const,
      removeForUser: async () => undefined,
      listForTenant: async () => [],
      deleteStale: async () => undefined,
    },
    pushSender: input.pushSender ?? {
      configured: false,
      acceptsBundleId: () => true,
      send: async () => 'failed',
    },
    purchases: {
      createMemberGrant: async (purchase) => ({
        member: {
          id: purchase.memberId,
          tenantId: purchase.tenantId,
          userId: purchase.userId,
          email: purchase.email,
          displayName: null,
          tags: [],
          marketingConsents: {},
          externalCustomerIds: {},
          createdAt: purchase.createdAt,
          deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
    dmOptOutAt: null,
        },
        grantCreated: true,
      }),
    },
    email: {
      healthcheck: async () => ok({ healthy: true }),
      test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
      send: async () => ({ ok: true, value: { messageId: 'test-message-id' } }),
    },
    emailSender: {
      send: async () => ok({ messageId: 'test-message-id', transport: 'platform' }),
    },
    emailTransport: workspaceEmailTransport({
      settings: { findByTenant: async (tenantId) => appDeps.marketing?.sesSettings.findByTenant(tenantId) ?? null },
      tenantSecrets: { listByTenant: (tenantId) => appDeps.tenantSecrets.listByTenant(tenantId) },
    }),
    emailTransports: orderedEmailTransports({
      resolve: async () => ({
        healthcheck: async () => ok({ healthy: true }),
        test: async () => ok({ code: 'email.available', message: 'Email is available.' }),
        send: async () => ok({ messageId: 'transport-test-message-id' }),
      }),
    }),
    emailOutbox: {
      enqueue: async (message) => ok({ id: message.id }),
      deferTenant: async () => undefined,
      claimBatch: async () => ok([]),
      markSent: async () => ok(undefined),
      markFailed: async () => ok({ redacted: false }),
      correlateBySesMessageId: async () => null,
      markDelivery: async () => ok(undefined),
    },
    memberCreation: {
      run: async (_tenantId, operation) => operation({
        authPort: appDeps.authPort,
        members: appDeps.members,
        products: appDeps.products,
        grants: appDeps.grants,
        auditEvents: appDeps.auditEvents,
      }),
    },
    enrollmentTransaction: {
      run: async (operation) => operation({
        members: {
          findById: async (_tenantId, id) => members.find((member) => member.id === id) ?? null,
          findByEmail: async (_tenantId, email) => members.find((member) => member.email === email) ?? null,
          listWithProductIds: async () => [],
          create: async (_tenantId, member) => { members.push(member); },
          updateEmail: async () => null,
          updateLanguage: async () => null,
          updateVideoAutoplay: async () => null,
          updateDisplayName: async () => null,
          updateDmOptOut: async () => null,
        setBanned: async () => null,
        },
        grants: {
          findById: async () => null,
          findGrant: async () => null,
          createGrant: async () => true,
          setGrantWindow: async () => null,
          revokeGrant: async () => null,
          listForMemberWithProductNames: async () => [],
          listActiveForMember: async () => [],
          listGrantedProducts: async () => [],
        },
        emailOutbox: {
          hasPurchaseConfirmation: async () => false,
          enqueue: async (message) => ok({ id: message.id }),
          deferTenant: async () => undefined,
      claimBatch: async () => ok([]),
          markSent: async () => ok(undefined),
          markFailed: async () => ok({ redacted: false }),
        },
      }),
    },
    subscriptionAdoptionTransaction: { run: async (_tenantId, _stripe, operation) =>
      operation({ ...appDeps, customerOwners: { claimStripeCustomer: async () => 'this-workspace' },
        members: { ...appDeps.members, findByIdForShare: (tenantId, memberId) => appDeps.members.findById(tenantId, memberId) },
        configSources: workspaceOnlyConfigSources }) },
    paymentTransaction: {
      run: async (operation) =>
        operation({
          members: appDeps.members,
          grants: appDeps.grants,
          orders: appDeps.orders,
          subscriptions: appDeps.subscriptions,
          paymentRefunds: appDeps.paymentRefunds,
          couponRedemptions: appDeps.couponRedemptions ?? {
            counts: async () => ({ total: 0, member: 0 }),
            createOrderAndClaim: async () => false,
          },
          emailOutbox: appDeps.emailOutbox,
          autoInvoiceJobs: input.autoInvoiceJobs ?? createAutoInvoiceJobFake().repository,
          orderRefundJobs: createOrderRefundJobFake().repository,
          checkoutConsentJobs: {
            enqueue: async () => undefined,
            lockPending: async () => null,
            complete: async () => undefined,
          },
          consentTransaction: { run: (nested) => appDeps.paymentTransaction.run(nested) },
          consents: appDeps.consents,
          marketingConsents: appDeps.marketing?.marketingConsents ?? new InMemoryMarketingConsentRepository(),
          confirmations: appDeps.marketing?.confirmations ?? new InMemoryConsentConfirmationTokenRepository(),
          processedPaymentEvents: appDeps.processedPaymentEvents,
          enrollmentTransaction: appDeps.enrollmentTransaction,
          stock: appDeps.stock,
          freeCheckoutFulfilments: { lockStatus: async () => null },
        }),
    },
    dispatchEmails: input.dispatchEmails ?? (async () => ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 })),
    drainNotificationFanout: async () => ok({ jobsClaimed: 0, notificationsCreated: 0, jobsFailed: 0 }),
    stock: createStockRepositoryFake().repository,
    releaseExpiredStockReservations: async () => ok({ released: 0 }),
    sweepQuarantinedImages: async () => ok({ tenants: 0, removed: 0, failed: 0 }),
    sweepKeyDownloadFiles: async () => ok({ tenants: 0, removed: 0, failed: 0 }),
    dispatchAutoInvoices: input.dispatchAutoInvoices ?? (async () => ok({
      processed: false,
      processedCount: 0,
      orderId: null,
    })),
    dispatchOrderRefundJobs: input.dispatchOrderRefundJobs ?? (async () => ok({ processedCount: 0, outcomes: {} })),
    freeCheckoutFulfilments: createFreeCheckoutFulfilmentFake().repository,
    dispatchFreeCheckoutFulfilments: input.dispatchFreeCheckoutFulfilments ?? (async () => ok({ processedCount: 0, outcomes: {} })),
    dispatchOrderRefunds: () => undefined,
    notifyOrderPaid: () => undefined,
    dispatchEmail: () => undefined,
    emailDispatchSecret: 'test-email-dispatch-secret',
    emailDispatchCronSecret: 'test-email-dispatch-cron-secret',
    autoInvoiceDispatchSecret: 'test-auto-invoice-dispatch-secret',
    domainCheckSecret: 'test-domain-check-secret',
    operatorSecret: 'test-operator-secret',
    secretFingerprintReadSecret: 'test-secret-fingerprint-read-secret',
    secretFingerprints: [
      { name: 'CRON_SECRET', set: true, fingerprint: '0123456789abcdef' },
      { name: 'SMTP_PASSWORD', set: false, fingerprint: null },
    ],
    erasureBackfill: makeErasureBackfillFixture().deps,
    sanitizeStagingSecrets: input.sanitizeStagingSecrets ?? {
      production: false,
      databaseFingerprint: 'staging-fingerprint',
      productionDatabaseFingerprint: 'production-fingerprint',
      secrets: { listAll: async () => [], deleteById: async () => false },
      removeCopiedSignInState: async () => undefined,
      secretCrypto: {
        encrypt: () => ({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }),
        decrypt: () => ok('plaintext'),
      },
      platformAudit: { record: async () => undefined },
      environment: 'staging',
      ids: { nextId: () => 'audit-1' },
      clock: { nowIso: () => '2026-09-05T12:00:00.000Z' },
    },
    checkTenantDomains: input.checkTenantDomains
      ?? (async () => ok({ checked: 0, verified: 0, failed: 0, alerted: 0, studioOverrides: { checked: 0, unreachable: 0 } })),
    tenantDomainEvents: { append: async () => undefined },
    domainProvisioner: createManualDomainProvisioner(),
    devEmails: {
      findByRecipient: async () => null,
    },
    devMagicLinks: {
      findByEmail: async () => null,
    },
    productDrafts: { deleteDraft: async () => ({ kind: 'not_found' }) },
    products: {
      listByTenant: async (tenantId) => products.filter((candidate) => candidate.tenantId === tenantId),
      listPublishedByTenant: async (tenantId) =>
        products.filter((candidate) => candidate.tenantId === tenantId && candidate.published),
      findById: async (tenantId, id) =>
        products.find((candidate) => candidate.tenantId === tenantId && candidate.id === id) ?? null,
      findByIds: async (tenantId, ids) =>
        products.filter((candidate) => candidate.tenantId === tenantId && ids.includes(candidate.id)),
      create: async () => 'created',
      update: async () => null,
      updateAccessItems: async () => null,
      publish: async () => null,
      setPublished: async () => undefined,
      bumpContentVersion: async () => undefined,
    },
    courses: {
      setArchived: async () => ({ kind: 'not_found' }),
      list: async () => [],
      findById: async () => null,
      findByIds: async () => [],
      create: async () => undefined,
      delete: async () => false,
    },
    modules: {
      list: async () => [],
      findById: async () => null,
      findByIds: async () => [],
      create: async () => undefined,
      delete: async () => false,
    },
    lessons: {
      list: async (tenantId) => (input.lessons ?? []).filter((lesson) => lesson.tenantId === tenantId),
      listPreviews: async () => [],
      listOutlines: async (tenantId) => (input.lessons ?? []).filter((lesson) => lesson.tenantId === tenantId),
      findById: async (tenantId, id) =>
        (input.lessons ?? []).find((lesson) => lesson.tenantId === tenantId && lesson.id === id) ?? null,
      findByIds: async (tenantId, ids) =>
        (input.lessons ?? []).filter((lesson) => lesson.tenantId === tenantId && ids.includes(lesson.id)),
      existingIds: async (tenantId, ids) =>
        (input.lessons ?? []).filter((lesson) => lesson.tenantId === tenantId && ids.includes(lesson.id)).map((lesson) => lesson.id),
      create: async () => undefined,
      delete: async () => false,
    },
    redirects: {
      findById: async () => null,
      findByFromPath: async () => null,
      listPage: async () => ({ redirects: [], total: 0 }),
      create: async () => 'saved' as const,
      update: async () => null,
      deleteById: async () => false,
      incrementHit: async () => undefined,
      commit: async () => 'saved' as const,
    },
    attachments: {
      create: async () => undefined,
      findById: async () => null,
      listByLesson: async () => [],
      listReadyByLesson: async () => [],
      markReady: async () => null,
      delete: async () => false,
    },
    lessonEditions: { list: async () => [], find: async () => null, mark: async () => 'conflict', unmark: async () => false },
    lessonEditionTransaction: { run: async () => { throw new Error('Unexpected lesson edition transaction'); } },
    courseWrites: serialCourseWriteFakeWithoutRollback({
      get courses() { return appDeps.courses; },
      get modules() { return appDeps.modules; },
      get lessons() { return appDeps.lessons; },
    }),
    entityVersions: {
      list: async () => [],
      findById: async () => null,
    },
    userDisplays: {
      findDisplayNames: async () => new Map(),
    },
    avatarSources: {
      listAvatarSources: async () => [],
    },
    accountAvatarTenants: { listTenantIdsForUser: async () => [] },
    accountAvatars: {
      findState: async () => ({ image: null, canImport: true }),
      setAvatar: async () => undefined,
      setAvatarIfMissing: async () => true,
      removeAvatar: async () => undefined,
    },
    avatarImages: {
      processStored: async () => ok(undefined),
      importRemote: async () => ok(undefined),
    },
    progress: {
      findByMemberAndCourse: async () => null,
      listByMember: async () => [],
      addCompletedLesson: async (_tenantId, input) => ({
        id: input.id,
        tenantId: _tenantId,
        memberId: input.memberId,
        courseId: input.courseId,
        completedLessonIds: [input.lessonId],
        updatedAt: input.now,
      }),
      setLastViewed: async (_tenantId, input) => ({
        id: input.id,
        tenantId: _tenantId,
        memberId: input.memberId,
        courseId: input.courseId,
        ...(input.lessonId === undefined ? {} : { lastViewedLessonId: input.lessonId }),
        ...(input.moduleId === undefined ? {} : { lastViewedModuleId: input.moduleId }),
        ...(input.chapterId === undefined ? {} : { lastViewedChapterId: input.chapterId }),
        completedLessonIds: [],
        updatedAt: input.now,
      }),
      update: async (_tenantId, progress) => progress,
      removeCompletedLesson: async (tenantId, input) => input.courseIds.map((courseId) => ({
        id: `progress-${courseId}`,
        tenantId,
        memberId: input.memberId,
        courseId,
        completedLessonIds: [],
        updatedAt: input.now,
      })),
      countReferencingLesson: async () => 0,
    },
    posts: {
      createPost: async (_tenantId, post) => post,
      findById: async () => null,
      findByIds: async () => [],
      countByAuthorSince: async () => 0,
      listRecentBodiesByAuthor: async () => [],
      listByAuthor: async () => [],
      listThreadsForContext: async () => ({ threads: [], nextCursor: null }),
      listThreadsForSpaces: async () => ({ threads: [], nextCursor: null }),
      listRepliesForRoots: async () => new Map(),
      countRepliesIncludingDeleted: async () => new Map(),
      listReplies: async () => [],
      updateBody: async () => null,
      softDelete: async () => null,
      purge: async () => false,
      setPinned: async () => null,
      listPinnedForContext: async () => [],
      countPinnedForContext: async () => 0,
      latestRootPostAt: async () => new Map(),
      search: async () => [],
    },
    spaces: {
      list: async () => [],
      findById: async () => null,
      findBySlug: async () => null,
      create: async () => undefined,
      update: async () => null,
      setArchived: async () => null,
      delete: async () => false,
      stats: async () => new Map(),
    },
    reactions: {
      add: async () => true,
      remove: async () => false,
      summarize: async () => new Map(),
    },
    spaceSubscriptions: {
      follow: async () => undefined,
      unfollow: async () => false,
      listFollowersPage: async () => [],
      listForUser: async () => [],
    },
    spaceSeen: {
      markSeen: async () => undefined,
      listForUser: async () => [],
    },
    threadSubscriptions: {
      upsert: async (tenantId, subscription) => ({
        tenantId,
        userId: subscription.userId,
        rootPostId: subscription.rootPostId,
        createdAt: subscription.createdAt,
        mutedAt: null,
      }),
      mute: async (tenantId, subscription) => ({
        tenantId,
        userId: subscription.userId,
        rootPostId: subscription.rootPostId,
        createdAt: subscription.mutedAt,
        mutedAt: subscription.mutedAt,
      }),
      listSubscribersPage: async () => [],
      listForUser: async () => [],
    },
    events: {
      findById: async () => null,
      insert: async (_tenantId, spaceEvent) => spaceEvent,
      update: async () => err(notFound('Event not found')),
      softDelete: async () => null,
      listForSpace: async () => ({ events: [], nextCursor: null }),
      listUpcomingForSpaces: async () => [],
    },
    eventRsvps: {
      upsert: async (tenantId, rsvp) => ({ tenantId, ...rsvp }),
      countsForEvents: async () => new Map(),
      listForViewer: async () => [],
    },
    dmConversations: {
      findById: async () => null,
      findByParticipants: async () => null,
      insert: async (_tenantId, conversation) => conversation,
      listForParticipant: async () => ({ conversations: [], nextCursor: null }),
      countCreatedBySince: async () => 0,
      countUnreadForParticipant: async () => 0,
      applyLastMessage: async () => null,
    },
    dmMessages: {
      insert: async (_tenantId, message) => message,
      listForConversation: async () => ({ messages: [], nextCursor: null }),
      countRecentBySender: async () => 0,
    },
    dmConversationStates: {
      findForViewer: async () => [],
      markRead: async (tenantId, input) => ({ tenantId, ...input }),
    },
    dmReports: {
      open: async (_tenantId, report) => report,
      listByStatus: async () => ({ reports: [], nextCursor: null }),
      countOpen: async () => 0,
      resolve: async () => null,
    },
    memberBlocks: {
      block: async () => true,
      unblock: async () => true,
      findDirections: async (_tenantId, query) =>
        new Map(query.otherUserIds.map((userId) => [userId, { blockedByViewer: false, blocksViewer: false }])),
    },
    dispatchNotificationFanout: () => undefined,
    fanoutBatches: {
      listAccessForUsers: async () => [], listStaffPage: async () => [],
      subscribeStaff: async () => undefined, listNotificationsForSource: async () => [],
    },
    fanoutJobs: { claimDue: async () => [], save: async () => undefined },
    notifications: {
      insert: async (_tenantId, notification) => notification,
      insertMany: async (_tenantId, batch) => batch,
      listForRecipient: async () => ({ notifications: [], nextCursor: null }),
      markRead: async () => null,
      markAllRead: async () => 0,
      unreadCount: async () => 0,
      hasUnreadDmNotification: async () => false,
      markDmConversationRead: async () => 0,
    },
    notificationChannels: [],
    realtimeBus: {
      publish: () => undefined,
      subscribe: () => () => undefined,
    },
    links: {
      conversationUrl: async ({ conversationId }) => `http://localhost/messages/${conversationId}`,
      eventUrl: async ({ spaceId, eventId }) => `http://localhost/community/${spaceId}/events/${eventId}`,
      lessonDiscussionUrl: async ({ lessonId }) => `http://localhost/my/courses/c1/lessons/${lessonId}`,
      spaceUrl: async ({ spaceId, rootPostId }) =>
        `http://localhost/community/${spaceId}${rootPostId === undefined ? '' : `/posts/${rootPostId}`}`,
    },
    tenantDomains,
    surfaceAssignments,
    surfaceOrigins: scenarioOrigins ?? { ...surfaceRouting, tenantDomains, surfaceAssignments },
    tenants: {
      findById: async (tenantId) => tenants.find((tenant) => tenant.id === tenantId) ?? null,
      findBySlug: async (slug) => tenants.find((tenant) => tenant.slug === slug) ?? null,
      findSole: async () => tenants.length === 1 ? tenants[0] ?? null : null,
      hasAny: async () => tenants.length > 0,
      findSettings,
      changeSettings: inMemoryChangeSettings(findSettings, undefined, { listSurfaceAssignments: (tenantId) => surfaceAssignments.listByTenant(tenantId) }),
      createTenantWithOwnerGrant: async (tenant) => ({
        id: tenant.tenant.id,
        slug: tenant.tenant.slug,
        name: tenant.tenant.name,
        status: 'active',
        plan: 'self_hosted',
        contentVersion: 1,
      }),
    },
    telemetryTenantDirectory: { listTenantIds: async () => [] },
    tenantDirectory: {
      listAll: async () => tenants,
    },
    certificateAdmission: {
      domains: { findByDomain: async () => null },
      tenants: { findBySlug: async (slug) => tenants.find((tenant) => tenant.slug === slug) ?? null },
      buckets: { claim: async () => true },
      directory: { readSnapshot: async () => ({ workspaceSlugs: tenants.map((tenant) => tenant.slug), verifiedDomains: [] }) },
    },
    consents: {
      record: async () => undefined,
      listByEmail: async () => [],
    },
    onboardingState: {
      findDismissedAt: async () => null,
      dismiss: async () => undefined,
    },
    tenantAccess: {
      listTenantsForStaff: async () => memberships,
      listStaffForTenant: async () => [],
      findStaffGrant: async () => null,
      findMember: async (tenantId) =>
        members.find((candidate) => candidate.tenantId === tenantId) ?? null,
    },
    signInTelemetrySecret: 'test-sign-in-telemetry-secret',
    accountSecurity: {
      read: async () => input.accountSecurity ?? { hasPassword: false, twoFactorEnabled: false },
    },
    accountIdentities: { findById: async () => null },
    accountEmailChange: {
      auth: { verifyPassword: async () => 'invalid', sendEmailChangeLink: async () => undefined },
      requests: { replacePending: async () => undefined, discardPending: async () => undefined, findPending: async () => null, apply: async () => ({ status: 'invalid' }), purgeExpiredBefore: async () => 0 },
      tokens: { issue: () => ({ token: 'token', tokenHash: 'hash' }), digest: (value) => `digest:${value}` },
    },
    checkoutTestTokens: checkoutTestTokens.repository,
    checkoutTestTokenCodec: checkoutTestTokens.codec,
    ksefValidatorHealth: async () => 'ok',
    health: {
      pingDatabase: async () => input.databaseUp ?? true,
      migrationCounts: async () => input.migrationCounts ?? { expected: 82, applied: 82, current: true },
      schemaStatus: async () => input.schemaStatus ?? {
        expectedMigrations: 82,
        appliedMigrations: 82,
        schemaCurrent: true,
        schemaFingerprint: 'c087b16a6bb6',
        schemaFingerprintMatch: true,
      },
    },
    appVersion: '0.1.0-test',
    commitSha: 'test-sha',
    deploymentIdentity: {
      environment: 'preview',
      production: false,
      commit: 'test-sha',
      databaseFingerprint: 'b1bfbb98b4f7',
    },
    databaseIdentity: '0123456789abcdef',
    tenantCreationMode: 'open',
    builtinStorefront: 'disabled',
    shopManagementKeysSwitch: 'enabled',
    ids: { nextId: () => `id-${String(++nextId)}` },
    consentTokens: { nextToken: () => `confirmation-${String(++nextId)}` },
    clock: { nowIso: () => '1998-07-12T00:00:00.000Z' },
    logger: input.logger ?? { error: () => undefined, warn: () => undefined },
    baseDomain: 'localhost',
    platformHost: 'start.localhost',
    singleTenantMode: input.singleTenantMode ?? false,
    appBaseUrl: 'http://localhost:48730',
    deploymentAuthOrigins: [],
    customDomainTarget: 'start.localhost',
    devEndpoints: { simulatedPayments: false, exposeMagicLinks: false },
    authConfig: { googleEnabled: false },
    authTrustedProxyHeader: null,
    internalRoutesProxyHeader: null,
  };
  return appDeps;
};

const completeSettings = tenantSettingsSchema.parse({
  name: 'Acme', defaultLanguage: 'en',
  socialLinks: [{ label: 'Community', url: 'https://example.test/community' }],
  signInNotice: { enabled: true, text: 'Welcome' },
  billingPortalUrl: 'https://billing.example.test/portal',
  supportEmail: 'private@example.test', supportConfigured: false,
  supportUrl: 'https://example.test/support',
  videoAutoplayDefault: true, memberVideoAutoplayOverride: true,
  bunnyStreamLibraryId: '12345', bunnyStreamCdnHostname: 'video.example.test',
  logoUrl: 'https://example.test/logo.png', logoDarkUrl: 'https://example.test/dark.png',
  accentColor: '#112233', accentLight: '#445566', faviconUrl: 'https://example.test/icon.png',
  ogTitle: 'Acme learning', ogDescription: 'Learn with us', ogImageUrl: 'https://example.test/social.png',
  termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy',
  defaultHomeSpaceId: 'space-1', directMessagesEnabled: true,
  analyticsTagId: 'G-ABC123', analyticsMetaPixelId: '123456789',
  analyticsConsentCookieName: 'consent', analyticsConsentCookieValue: 'analytics:true',
  analyticsLoadWithoutConsent: true,
  checkoutAppearance: {
    displayName: 'Acme Checkout', logoUrl: 'https://example.test/logo.png', iconUrl: 'https://example.test/icon.png',
    backgroundColor: '#112233', buttonColor: '#445566', fontFamily: 'inter', borderStyle: 'rounded',
  },
  autoIssueInvoices: true, autoIssueInvoiceScope: 'all', ksefSubmissionMode: 'manual',
  invoiceVatMode: 'rate', invoiceVatRatePercent: 23,
  invoiceExemptionBasisKind: 'other', invoiceExemptionBasis: 'Example exemption basis',
  invoicingProvider: 'ksef', invoiceSellerName: 'Acme Seller', invoiceSellerAddress: '10 Example Street',
  shippingRates: [{
    id: 'locker', label: 'Parcel locker', amountCents: 1500, vatRatePercent: 23,
    carrier: 'inpost', pickupPoint: 'inpost_locker', active: true, deliveryEstimateDays: { min: 1, max: 3 },
  }],
  inpostGeowidgetToken: 'example-geowidget-token',
});

const memberSettingsProjection = {
  settings: {
    billingPortalUrl: 'https://billing.example.test/portal',
    supportConfigured: true,
    supportUrl: 'https://example.test/support',
    videoAutoplayDefault: true,
    memberVideoAutoplayOverride: true,
  },
};

const requestPublicOffer = (app: ReturnType<typeof buildApp>, headers: Record<string, string>) =>
  app.request(API_PATHS.publicOffer, { headers });

const scopedApp = (
  scope: 'none' | 'member' | 'banned-member' | 'staff' | 'owner',
  options: { memberDeletedAt?: string; marketing?: MarketingAppDeps; overrides?: Partial<AppDeps> } = {},
) => {
  const base = deps();
  const member: Member = {
    id: 'member-1',
    tenantId: acme.id,
    userId: 'user-1',
    email: 'user@acme.test',
    displayName: 'User',
    tags: [],
    marketingConsents: {},
    externalCustomerIds: {},
    createdAt: '1998-07-12T00:00:00.000Z',
    deletedAt: options.memberDeletedAt ?? null,
    bannedAt: scope === 'banned-member' ? '1998-07-12T00:00:00.000Z' : null,
    bannedReason: null,
    bannedByUserId: null,
    dmOptOutAt: null,
  };
  const staffGrant: Membership = { tenant: acme, staffRole: scope === 'owner' ? 'owner' : 'admin', source: 'direct' };
  const post: Post = {
    id: 'post-1',
    tenantId: acme.id,
    contextKind: 'space',
    contextId: 'space-1',
    rootPostId: 'post-1',
    parentPostId: null,
    authorUserId: 'user-2',
    authorDisplay: 'Author',
    authorIsStaff: false,
    body: 'Pinned',
    bodyFormat: 'plain',
    createdAt: '1998-07-12T00:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    pinnedAt: null,
  };
  return buildApp({
    ...base,
    authPort: {
      ...base.authPort,
      getAuthenticatedUser: async () => ({
        sessionId: 'session-1',
        userId: 'user-1',
        email: 'user@acme.test',
        name: 'User',
        emailVerified: true,
        image: null,
      }),
    },
    tenantAccess: {
      ...base.tenantAccess,
      findStaffGrant: async () => (scope === 'staff' || scope === 'owner' ? staffGrant : null),
      findMember: async () => (scope === 'member' || scope === 'banned-member' ? member : null),
    },
    members: {
      ...base.members,
      findById: async () => (scope === 'none' ? null : member),
      setBanned: async () => member,
    },
    tenants: {
      ...base.tenants,
      findSettings: async (tenantId) => {
        const settings = await base.tenants.findSettings(tenantId);
        return settings === null ? null : { ...settings, supportEmail: 'support@acme.test' };
      },
    },
    emailOutbox: {
      ...base.emailOutbox,
      enqueue: async (message) => ok({ id: message.id }),
    },
    posts: {
      ...base.posts,
      findById: async () => post,
      countPinnedForContext: async () => 0,
      purge: async () => false,
      setPinned: async (_tenantId, input) => ({
        ...post,
        pinnedAt: input.pinnedAt,
      }),
    },
    spaces: {
      ...base.spaces,
      findById: async () => ({
        id: 'space-1',
        tenantId: acme.id,
        slug: 'general',
        name: 'General',
        description: null,
        visibility: 'members',
        productIds: [],
        publicReadOnly: false,
        position: 0,
        archivedAt: null,
        createdAt: '1998-07-12T00:00:00.000Z',
      }),
    },
    reports: {
      ...base.reports,
      open: async (_tenantId, report) => report,
      findById: async () => ({
        id: 'report-1',
        tenantId: acme.id,
        postId: post.id,
        reporterUserId: member.userId,
        reporterDisplay: member.displayName,
        source: 'member',
        reason: 'spam',
        note: null,
        signals: null,
        status: 'open',
        createdAt: '1998-07-12T00:00:00.000Z',
        resolvedAt: null,
        resolvedByUserId: null,
      }),
      resolve: async (_tenantId, input) => ({
        id: input.id,
        tenantId: acme.id,
        postId: post.id,
        reporterUserId: member.userId,
        reporterDisplay: member.displayName,
        source: 'member',
        reason: 'spam',
        note: null,
        signals: null,
        status: input.status,
        createdAt: '1998-07-12T00:00:00.000Z',
        resolvedAt: input.resolvedAt,
        resolvedByUserId: input.resolvedByUserId,
      }),
    },
    orders: {
      ...base.orders,
      listPaidWithoutGrant: async () => [],
    },
    marketing: options.marketing ?? marketingDeps(),
    ...options.overrides,
  });
};

describe('order list payment mode', () => {
  const harness = () => {
    const stored = [
      { id: 'acme-live', tenantId: acme.id, mode: 'live' },
      { id: 'acme-test', tenantId: acme.id, mode: 'test' },
      { id: 'studio-live', tenantId: 't-studio', mode: 'live' },
      { id: 'studio-test', tenantId: 't-studio', mode: 'test' },
    ].map((row) => orderListItemSchema.parse({
      ...row,
      memberId: 'buyer', productId: 'paperback', priceId: 'price', kind: 'one_time', status: 'paid',
      amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
      createdAt: '2026-11-10T12:00:00.000Z', memberEmail: 'buyer@example.com', memberName: 'Buyer',
      productTitle: 'Paperback', couponCode: null,
    }));
    const list = vi.fn<AppDeps['orders']['list']>(async (tenantId, filters) => {
      const orders = stored.filter((row) => row.tenantId === tenantId && (filters.mode === undefined || row.mode === filters.mode));
      return { orders, total: orders.length };
    });
    return { app: scopedApp('staff', { overrides: { orders: { ...deps().orders, list } } }), list };
  };

  it.each(['live', 'test'] as const)('returns only this tenant and mode=%s', async (mode) => {
    const h = harness();
    const response = await h.app.request(`/api/orders?mode=${mode}`, { headers: { host: 'acme.localhost' } });
    const payload = envelopeSchema(ordersListOutputSchema).parse(await response.json());
    expect(response.status).toBe(200);
    if (!payload.ok) throw new Error(payload.error.message);
    expect(payload.data.orders.map((row) => row.id)).toEqual([`acme-${mode}`]);
    expect(payload.data.total).toBe(1);
    expect(h.list).toHaveBeenCalledExactlyOnceWith(acme.id, { mode, page: 1, pageSize: 20 });
  });

  it('preserves both modes when omitted without returning another tenant', async () => {
    const h = harness();
    const response = await h.app.request('/api/orders', { headers: { host: 'acme.localhost' } });
    const payload = envelopeSchema(ordersListOutputSchema).parse(await response.json());
    expect(response.status).toBe(200);
    if (!payload.ok) throw new Error(payload.error.message);
    expect(payload.data.orders.map((row) => row.id)).toEqual(['acme-live', 'acme-test']);
    expect(payload.data.total).toBe(2);
    expect(h.list).toHaveBeenCalledExactlyOnceWith(acme.id, { page: 1, pageSize: 20 });
  });

  it('passes the invoice, billing and sort parameters of the list and the export to the repository', async () => {
    const h = harness();
    const search = 'invoice=without&billing=company&invoiceRequested=unknown&sortBy=amountCents&sortDirection=asc';
    expect((await h.app.request(`/api/orders?${search}`, { headers: { host: 'acme.localhost' } })).status).toBe(200);
    expect((await h.app.request(`/api/orders/export?format=csv&${search}`, { headers: { host: 'acme.localhost' } })).status).toBe(200);
    const filters = { invoice: 'without', billing: 'company', invoiceRequested: 'unknown', sortBy: 'amountCents', sortDirection: 'asc' };
    expect(h.list.mock.calls).toEqual([
      [acme.id, { ...filters, page: 1, pageSize: 20 }],
      [acme.id, { ...filters, mode: 'live', page: 1, pageSize: 100 }],
    ]);
  });

  it.each(['staging', ''])('rejects invalid mode=%s before reading orders', async (mode) => {
    const h = harness();
    const response = await h.app.request(`/api/orders?mode=${mode}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.list).not.toHaveBeenCalled();
  });
});

describe('buyer physical order fulfilment', () => {
  it('shows the buyer the packing status and then the shipment staff recorded', async () => {
    const stand: Product = { ...product({ id: 'printed-stand', tenantId: acme.id, title: 'Printed stand', published: true }), type: 'physical' };
    let stored = orderListItemSchema.parse({
      id: 'order-1', tenantId: acme.id, memberId: 'member-1', productId: stand.id, priceId: null, kind: 'one_time', status: 'paid',
      mode: 'live', amountCents: 7398, currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
      createdAt: '1998-07-10T09:00:00.000Z', paidAt: '1998-07-10T09:01:00.000Z', memberEmail: 'user@acme.test', memberName: 'User',
      productTitle: stand.title, couponCode: null, fulfilmentStatus: 'to_pack',
      lines: [
        { productId: stand.id, name: stand.title, productType: 'physical', grossCents: 5899, netCents: 4796, vatRate: 23, vatCents: 1103, vatExemptionBasis: null, issuedCount: 0 },
        { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499, netCents: 1219, vatRate: 23, vatCents: 280, vatExemptionBasis: null, issuedCount: null },
      ],
      shipping: {
        rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost',
        pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
        address: { name: 'User', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
        phone: null,
      },
    });
    const base = deps();
    const overrides: Partial<AppDeps> = {
      products: {
        ...base.products,
        findByIds: async (tenantId, ids) => (tenantId === acme.id && ids.includes(stand.id) ? [stand] : []),
      },
      orders: {
        ...base.orders,
        listForMember: async (tenantId, memberId) => (tenantId === acme.id && memberId === stored.memberId ? [stored] : []),
      },
      orderDetails: { findById: async (tenantId, id) => (tenantId === acme.id && id === stored.id ? stored : null) },
      orderFulfilment: {
        ship: async (tenantId, input) => {
          if (tenantId !== acme.id || input.orderId !== stored.id) return err(notFound('Order was not found'));
          stored = { ...stored, fulfilmentStatus: 'shipped', shipment: input.shipment };
          return ok(stored);
        },
      },
    };
    const headers = { [TENANT_HEADER]: 'acme' };
    const myProducts = async () => {
      const response = await scopedApp('member', { overrides }).request(API_PATHS.myProducts, { headers });
      expect(response.status).toBe(200);
      const payload = envelopeSchema(myProductsOutputSchema).parse(await response.json());
      if (!payload.ok) throw new Error(payload.error.message);
      return payload.data.products;
    };

    expect(await myProducts()).toEqual([expect.objectContaining({
      id: stand.id,
      shippedTo: 'WAW01M',
      fulfilment: { status: 'to_pack', shippedAt: null, carrier: null, trackingNumber: null, trackingUrl: null },
    })]);

    const shipped = await scopedApp('owner', { overrides }).request(API_PATHS.shipOrder.replace(':orderId', stored.id), {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ carrier: 'inpost', trackingNumber: '620000000000000000000001' }),
    });
    expect(shipped.status).toBe(200);

    expect(await myProducts()).toEqual([expect.objectContaining({
      id: stand.id,
      fulfilment: {
        status: 'shipped',
        shippedAt: '1998-07-12T00:00:00.000Z',
        carrier: 'inpost',
        trackingNumber: '620000000000000000000001',
        trackingUrl: 'https://inpost.pl/sledzenie-przesylek?number=620000000000000000000001',
      },
    })]);
  });
});

const marketingDeps = (): MarketingAppDeps => {
 const confirmations = new InMemoryConsentConfirmationTokenRepository();
 const base: Omit<MarketingAppDeps, 'delivery' | 'marketingOutbox' | 'snsInbox'> = {
  emailTransport: workspaceEmailTransport({ settings: { findByTenant: (tenantId) => base.sesSettings.findByTenant(tenantId) }, credentials: { resolve: (tenantId) => base.marketingCredentials.resolve(tenantId) } }),
  confirmationTransaction: { run: async (_, operation) => operation({ ...marketingContactDeps(), forms: new InMemoryMarketingSignupFormRepository(), confirmations: base.confirmations, consents: base.marketingConsents, outbox: new InMemoryEmailOutboxRepository() }) },
 htmlToText: createHtmlToText(), waiter: { wait: async () => undefined },
  runs: new InMemorySchedulerRunRepository(),
  events: new InMemoryEmailEventRepository(),
  emailSends: {
    listPage: async () => ({ sends: [], nextCursor: null }),
    findById: async () => null,
    listByEmailAcrossKinds: async () => [],
    listForMember: async () => [],
  },
  definitions: new InMemoryConsentDefinitionRepository(),
  marketingConsents: new InMemoryMarketingConsentRepository(confirmations),
  confirmations,
  campaigns: new InMemoryCampaignRepository(),
  layouts: new InMemoryEmailLayoutRepository(),
  campaignSends: new InMemoryCampaignSendRepository(),
  audience: new InMemoryMarketingAudienceRepository(),
  suppressions: new InMemorySuppressionRepository(),
  unsubscribes: new InMemoryUnsubscribeTokenRepository(),
  sesSettings: new InMemoryTenantSesSettingsRepository(),
  snsDeliveries: new InMemorySnsWebhookDeliveryRepository(),
  platformTransactionalPool: {
    usage: async () => ({ sent: 0, reserved: 0 }),
    reserve: async () => true,
    settle: async () => undefined,
    recordCapExemptSend: async () => undefined,
  },
  documents: {
    create: async () => undefined,
    findById: async () => null,
    list: async () => [],
    listVersions: async () => [],
    saveDraft: async () => null,
    publishDraft: async () => null,
    findPublishedVersionById: async () => null,
    findLatestPublished: async (tenantId, slug) => tenantId === 't-acme' && slug === 'terms' ? {
      document: { id: 'document-1', tenantId, slug, title: 'Terms', status: 'published', createdAt: '1998-07-22T00:00:00.000Z', updatedAt: '1998-07-22T00:00:00.000Z' },
      version: { id: 'version-1', tenantId, documentId: 'document-1', version: 1, content: 'Immutable terms', publishedAt: '1998-07-22T00:00:00.000Z', createdAt: '1998-07-22T00:00:00.000Z', createdBy: 'staff' },
    } : null,
    findPublishedVersion: async () => null,
  },
  idempotency: new InMemoryAutomationIdempotencyRepository(),
  marketingSes: new FakeSesMarketingSender(),
  marketingCredentials: { resolve: async () => ok({ accessKeyId: 'key', secretAccessKey: 'secret', region: 'eu-central-1' }) },
  quotaReader: undefined,
  throttle: new InMemoryMarketingThrottleRepository(),
  hmac: new FakeEmailHmac(),
  sns: new FakeSnsVerifier(ok({ type: 'Notification', topicArn: 'topic', message: '{}', subscribeUrl: null })),
  scheduler: new FakeScheduler(),
  tickSecret: 'test-marketing-tick-secret',
  cronSecret: 'test-marketing-cron-secret',
  dispatchCampaign: async () => ok({ leased: true, yieldedToTransactional: false, sent: 0, failed: 0, skipped: 0 }),
  dispatchScheduledMarketing: async () => ok({
    campaignsDispatched: 0,
    retentionTenantsProcessed: 0,
    identityChecksPerformed: 0,
    reputationAlertsSent: 0,
  }),
};
return Object.assign(base, createInMemoryMarketingDelivery(() => ({ ...base, sends: base.campaignSends, outbox: new InMemoryEmailOutboxRepository() })));
};

const marketingApp = (
  marketing = marketingDeps(),
  logger?: AppDeps['logger'],
  scopes: TenantApiKey['scopes'] = null,
): ReturnType<typeof buildApp> => {
  const configured = deps(logger === undefined ? {} : { logger });
  configured.marketing = marketing;
  configured.tenantApiKeys = {
    listByTenant: async () => [],
    create: async () => undefined,
    findActiveByHash: async (tenantId, hash) => tenantId === 't-acme' && hash === 'hash:marketing-key' ? {
      id: 'api-key-1', tenantId, name: 'Marketing', keyHash: hash,
      scopes,
      createdAt: '1998-07-22T00:00:00.000Z', expiresAt: null, revokedAt: null,
    } : null,
    revoke: async () => null,
  };
  return buildApp(configured);
};

const transactionalM2mApp = (options: {
  scopes?: readonly ('enrollment' | 'marketing' | 'transactional')[];
  transport?: boolean;
  perMinute?: number;
} = {}) => {
  const configured = deps();
  const marketing = marketingDeps();
  const events = new InMemoryEmailEventRepository();
  marketing.events = events;
  const outbox = new InMemoryEmailOutboxRepository(events);
  const counts = new Map<string, number>();
  configured.marketing = marketing;
  configured.emailOutbox = outbox;
  configured.tenantApiKeys = {
    listByTenant: async () => [],
    create: async () => undefined,
    findActiveByHash: async (tenantId, hash) => {
      if (tenantId !== 't-acme' || !['hash:transactional-key', 'hash:other-transactional-key'].includes(hash)) return null;
      return {
        id: hash === 'hash:transactional-key' ? 'transactional-key-id' : 'other-transactional-key-id',
        tenantId,
        name: hash === 'hash:transactional-key' ? 'orders-app' : 'billing-app',
        keyHash: hash,
        scopes: [...(options.scopes ?? ['transactional'])],
        createdAt: '1998-08-10T00:00:00.000Z',
        expiresAt: null,
        revokedAt: null,
      };
    },
    revoke: async () => null,
  };
  configured.emailTransports = orderedEmailTransports({
    resolve: async () => options.transport === false ? null : configured.email,
  });
  configured.m2mTransactionalRateLimits = { perMinute: options.perMinute ?? 60, perDay: 5000 };
  configured.apiKeyRateLimits = {
    claim: async (_tenantId, claim) => {
      const key = `${claim.apiKeyId}:${claim.period}:${claim.windowStartedAt}`;
      const count = counts.get(key) ?? 0;
      if (count >= claim.limit) return false;
      counts.set(key, count + 1);
      return true;
    },
    release: async () => undefined,
  };
  return { app: buildApp(configured), marketing, outbox };
};

const importM2mApp = (options: {
  scopes?: readonly TenantApiKeyScope[] | null;
  rateLimited?: boolean;
  importUsers?: Partial<AppDeps['importUsers']>;
  overrides?: Partial<AppDeps>;
} = {}) => {
  const configured = { ...deps(), ...options.overrides };
  const mutations: ImportContentMutation[] = [];
  const userMutations: Parameters<AppDeps['importUsers']['commit']>[1][] = [];
  const redirectMutations: Parameters<AppDeps['redirects']['commit']>[1][] = [];
  configured.tenantApiKeys = {
    listByTenant: async () => [],
    create: async () => undefined,
    findActiveByHash: async (tenantId, hash) => tenantId === 't-acme' && hash === 'hash:import-key' ? {
      id: 'import-key-id',
      tenantId,
      name: 'Migration',
      keyHash: hash,
      scopes: options.scopes === null ? null : [...(options.scopes ?? ['import:content'])],
      createdAt: '1998-08-10T00:00:00.000Z',
      expiresAt: '1998-08-20T00:00:00.000Z',
      revokedAt: null,
    } : null,
    revoke: async () => null,
  };
  configured.importContent = {
    commit: async (_tenantId, _plan, decide) => {
      const decided = decide({ latestEvent: null, target: null, publishedProducts: [], modules: [] });
      if (!decided.ok) return { refused: decided.error };
      mutations.push(decided.value);
      return 'saved';
    },
  };
  configured.importUsers = {
    ...configured.importUsers,
    ...options.importUsers,
    commit: async (_tenantId, mutation) => {
      userMutations.push(mutation);
      return 'saved';
    },
  };
  configured.redirects = {
    ...configured.redirects,
    commit: async (_tenantId, mutation) => {
      redirectMutations.push(mutation);
      return 'saved';
    },
  };
  configured.importUsersReader = readOnlyImportUsers(configured.importUsers);
  configured.contentHash = { sha256: (content) => String(content) };
  configured.apiKeyRateLimits = options.overrides?.apiKeyRateLimits ?? {
    claim: async () => options.rateLimited !== true,
    release: async () => undefined,
  };
  return { app: buildApp(configured), mutations, userMutations, redirectMutations };
};

const ksefDeps = (dispatch: NonNullable<AppDeps['ksef']>['dispatch']): NonNullable<AppDeps['ksef']> => {
  return {
    environment: 'test',
    credentials: {
      resolve: async (_tenantId, mode = 'live') => ok({
        tenantId: 't-acme',
        credentialSlot: mode,
        token: 'token',
        contextNip: '5555555555',
      }),
    },
    numbers: {
      allocate: async () => ok({ p2: 'FV/1998/000001', sequence: 1 }),
    },
    artifacts: {
      findByKey: async () => null,
      store: async () => true,
    },
    hash: { sha256: () => 'a'.repeat(64) },
    validator: { validate: async () => ok(undefined) },
    pdf: { render: () => new Uint8Array() },
    client: {
      validateCredentials: async () => ok({ diagnostic: 'ok' }),
      openSession: async () => ok({ sessionReference: 'session-1' }),
      submitInvoice: async () => ok({ invoiceReference: 'invoice-1' }),
      listSessionInvoices: async () => ok([]),
      getInvoiceStatus: async () => ok({
        code: 150,
        description: 'processing',
        details: [],
        extensions: {},
        ksefNumber: null,
        acquisitionAt: null,
        invoicingAt: null,
        permanentStorageAt: null,
      }),
      downloadUpo: async () => ok('<UPO/>'),
      verifyDuplicateOriginal: async () => ok(true),
      closeSession: async () => ok(undefined),
    },
    jobs: {
      claimDue: async () => null,
      reschedule: async () => true,
      complete: async () => true,
    },
    dispatchSecret: 'test-ksef-cron-secret',
    dispatch,
  };
};

const ksefApp = (
  dispatch: NonNullable<AppDeps['ksef']>['dispatch'],
  rateLimitBuckets?: AppDeps['rateLimitBuckets'],
): ReturnType<typeof buildApp> => buildApp({
  ...deps(rateLimitBuckets === undefined ? {} : { rateLimitBuckets }),
  ksef: ksefDeps(dispatch),
});

const memberSurfaceMarketing = async (): Promise<MarketingAppDeps> => {
  const marketing = marketingDeps();
  await marketing.definitions.create('t-acme', {
    id: 'definition-news', tenantId: 't-acme', key: 'product-news', kind: 'optional_marketing',
    channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://acme.test/privacy' },
    status: 'active', createdAt: '1998-07-01T00:00:00.000Z', updatedAt: '1998-07-01T00:00:00.000Z',
  }, {
    id: 'definition-news-v1', tenantId: 't-acme', definitionId: 'definition-news', version: 1,
    label: 'Product news', documentVersionRef: { mode: 'url', url: 'https://acme.test/privacy?v=1' },
    createdAt: '1998-07-01T00:00:00.000Z', createdBy: 'staff',
  });
  await marketing.marketingConsents.record('t-acme', {
    id: 'consent-news', tenantId: 't-acme', memberId: null, email: 'member@example.test',
    definitionId: 'definition-news', definitionVersion: 1, wordingSnapshot: 'Product news',
    documentRefSnapshot: { mode: 'url', url: 'https://acme.test/privacy?v=1' }, status: 'confirmed',
    previousId: null, source: 'api', evidence: { collectedAt: '1998-07-01T00:00:00.000Z', proofRef: 'form' },
    occurredAt: '1998-07-01T00:00:00.000Z',
  });
  await marketing.unsubscribes.create('t-acme', {
    id: 'unsubscribe-news', tenantId: 't-acme', token: 'unsubscribe_token_123456789012345',
    email: 'member@example.test', memberId: null, campaignSendId: null,
    scope: 'consent:definition-news', createdAt: '1998-07-01T00:00:00.000Z', usedAt: null,
  });
  await marketing.marketingConsents.record('t-acme', {
    id: 'consent-pending', tenantId: 't-acme', memberId: null, email: 'pending@example.test',
    definitionId: 'definition-news', definitionVersion: 1, wordingSnapshot: 'Product news',
    documentRefSnapshot: { mode: 'url', url: 'https://acme.test/privacy?v=1' }, status: 'granted',
    previousId: null, source: 'api', evidence: { collectedAt: '1998-07-01T00:00:00.000Z', proofRef: 'form' },
    occurredAt: '1998-07-01T00:00:00.000Z',
  });
  await marketing.confirmations.create('t-acme', {
    id: 'confirmation-news', tenantId: 't-acme', token: 'confirmation_token_123456789012345',
    marketingConsentRowId: 'consent-pending', createdAt: '1998-07-01T00:00:00.000Z',
    expiresAt: '1998-07-20T00:00:00.000Z', usedAt: null,
  });
  return marketing;
};

describe('migration import HTTP surfaces', () => {
  const headers = {
    host: 'acme.localhost:48730',
    'x-api-key': 'import-key',
    'content-type': 'application/json',
  };

  it('authenticates, scope-checks, and imports a draft lesson through the M2M envelope', async () => {
    const { app, mutations } = importM2mApp();
    const response = await app.request(API_PATHS.m2mImportLessons, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          importKey: 'lesson-source',
          name: 'Lesson',
          isPreview: false,
          contents: [{ type: 'html', html: '<p>Lesson</p>' }],
        }],
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        results: [{ importKey: 'lesson-source', action: 'created', id: 'lesson-source' }],
        summary: { created: 1, updated: 0, unchanged: 0, failed: 0 },
      },
    });
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({
      kind: 'lesson',
      action: 'created',
      resource: { id: 'lesson-source', tenantId: 't-acme' },
      event: { apiKeyId: 'import-key-id', importKey: 'lesson-source' },
    });
  });

  it('returns record-level validation for publish attempts and preserves HTTP 200', async () => {
    const { app, mutations } = importM2mApp();
    const response = await app.request(API_PATHS.m2mImportProducts, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          importKey: 'product-source', type: 'course', slug: 'course', title: 'Course',
          description: '', coverUrl: null, priceCents: 0, currency: 'PLN', accessItems: [], published: true,
        }],
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        results: [{ importKey: 'product-source', action: 'error', error: { code: 'validation' } }],
        summary: { failed: 1 },
      },
    });
    expect(mutations).toEqual([]);
  });

  it('enforces validate scopes per record kind and performs no commit', async () => {
    const { app, mutations } = importM2mApp({ scopes: ['import:users'] });
    const response = await app.request(API_PATHS.m2mImportValidate, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          kind: 'course', importKey: 'course-source', name: 'Course', description: '',
          imageUrl: null, moduleOrder: [],
        }],
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        plan: { create: { course: 0 } },
        errors: [{ index: 0, kind: 'course', error: { code: 'forbidden' } }],
        warnings: [],
        valid: false,
      },
    });
    expect(mutations).toEqual([]);
  });

  it('rejects unscoped keys and returns retry metadata for exhausted import limits', async () => {
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{ importKey: 'lesson-source', name: 'Lesson', isPreview: false, contents: [] }],
      }),
    };
    const forbiddenResponse = await importM2mApp({ scopes: null }).app.request(API_PATHS.m2mImportLessons, request);
    const limitedResponse = await importM2mApp({ rateLimited: true }).app.request(API_PATHS.m2mImportLessons, request);

    expect(forbiddenResponse.status).toBe(403);
    expect(await forbiddenResponse.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(limitedResponse.status).toBe(429);
    expect(limitedResponse.headers.get('retry-after')).toBe('60');
    expect(await limitedResponse.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });

  it('imports members passwordless and rejects credential fields', async () => {
    const marker = `pbkdf2$25000$${'ab'.repeat(32)}$${'cd'.repeat(512)}`;
    const { app, userMutations } = importM2mApp({ scopes: ['import:users'] });
    const response = await app.request(API_PATHS.m2mImportMembers, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          importKey: 'member-source',
          email: 'USER@example.test',
          displayName: 'Jan Kowalski',
        }, {
          importKey: 'member-with-credential',
          email: 'other@example.test',
          displayName: 'Other User',
          legacyPasswordHash: marker,
        }],
      }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      data: {
        results: [
          { importKey: 'member-source', action: 'created', id: 'member-source' },
          {
            importKey: 'member-with-credential',
            action: 'error',
            error: expect.objectContaining({ code: 'validation' }),
          },
        ],
        summary: { created: 1, updated: 0, unchanged: 0, failed: 1 },
      },
    });
    expect(JSON.stringify(body)).not.toContain(marker);
    expect(userMutations[0]).toMatchObject({
      kind: 'member',
      resource: { email: 'user@example.test' },
      authUser: { emailVerified: true },
    });
    expect(userMutations).toHaveLength(1);
    expect(userMutations[0]).not.toHaveProperty('authUser.legacyPasswordHash');
    expect(userMutations[0]).not.toHaveProperty('authUser.credentialAccountId');
    expect(userMutations[0]).not.toHaveProperty('credentialEvent');
  });

  it('keeps user import writes isolated from content-scoped keys', async () => {
    const response = await importM2mApp({ scopes: ['import:content'] }).app.request(
      API_PATHS.m2mImportMembers,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          datasetVersion: 'together-import/v1',
          records: [{
            importKey: 'member-source',
            email: 'user@example.test',
            displayName: 'User',
          }],
        }),
      },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('rejects native member and product references for users-scoped grant imports', async () => {
    const member = {
      id: 'member-native', tenantId: 't-acme', userId: 'user-native',
      email: 'member@example.test', displayName: 'Member', legacyId: null,
      createdAt: '1998-08-01T00:00:00.000Z',
    };
    const { app, userMutations } = importM2mApp({
      scopes: ['import:users'],
      importUsers: { findMemberById: async (_tenantId, id) => id === member.id ? member : null },
    });
    const response = await app.request(API_PATHS.m2mImportGrants, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          importKey: 'grant-source',
          memberKey: 'member-native',
          productKey: 'acme-draft',
          startsAt: '1998-08-01T00:00:00.000Z',
          expiresAt: null,
        }],
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { results: [{ importKey: 'grant-source', action: 'error', error: { code: 'conflict' } }] },
    });
    expect(userMutations).toEqual([]);
  });

  it('activates the progress endpoint with the minimal completion-state schema', async () => {
    const progressCourse: Course = {
      id: 'course-native', tenantId: 't-acme', name: 'Course', description: '', imageUrl: null,
      moduleOrder: ['module-native'], legacyId: null, createdAt: '1998-08-01T00:00:00.000Z',
      publiclyVisible: false,
    };
    const progressLesson: CourseLesson = {
      id: 'lesson-native', tenantId: 't-acme', name: 'Lesson', isPreview: false, contents: [],
      legacyId: null, createdAt: '1998-08-01T00:00:00.000Z',
    };
    const progressModule: CourseModule = {
      id: 'module-native', tenantId: 't-acme', courseIds: [progressCourse.id], title: 'Module',
      prefix: null, name: 'Module', legacyId: null, createdAt: '1998-08-01T00:00:00.000Z',
      chapters: [{ id: 'chapter-native', name: 'Chapter', contents: [{
        id: 'content-native', name: 'Lesson', lessonId: progressLesson.id,
      }] }],
    };
    const member = {
      id: 'member-native', tenantId: 't-acme', userId: 'user-native',
      email: 'member@example.test', displayName: 'Member', legacyId: null,
      createdAt: '1998-08-01T00:00:00.000Z',
    };
    const base = deps({ lessons: [progressLesson] });
    const lineage = new Map<string, ImportAuditEvent>([
      ['member:member-native', {
        id: 'audit-member', tenantId: 't-acme', apiKeyId: 'import-key-id', kind: 'member',
        importKey: 'member-native', resourceId: 'member-native', action: 'created',
        payloadHash: 'a'.repeat(64), at: '1998-08-01T00:00:00.000Z',
      }],
      ['course:course-native', {
        id: 'audit-course', tenantId: 't-acme', apiKeyId: 'import-key-id', kind: 'course',
        importKey: 'course-native', resourceId: 'course-native', action: 'created',
        payloadHash: 'b'.repeat(64), at: '1998-08-01T00:00:00.000Z',
      }],
      ['lesson:lesson-native', {
        id: 'audit-lesson', tenantId: 't-acme', apiKeyId: 'import-key-id', kind: 'lesson',
        importKey: 'lesson-native', resourceId: 'lesson-native', action: 'created',
        payloadHash: 'c'.repeat(64), at: '1998-08-01T00:00:00.000Z',
      }],
    ]);
    const { app, userMutations } = importM2mApp({
      scopes: ['import:users'],
      overrides: {
        importAuditEvents: {
          append: async () => undefined,
          findLatestByImportKey: async (_tenantId, kind, importKey) =>
            lineage.get(`${kind}:${importKey}`) ?? null,
          listByApiKey: async () => ({ events: [], nextCursor: null }),
        },
        courses: {
          ...base.courses,
          list: async () => [progressCourse],
          findById: async (_tenantId, id) => id === progressCourse.id ? progressCourse : null,
        },
        modules: {
          ...base.modules,
          list: async () => [progressModule],
          findById: async (_tenantId, id) => id === progressModule.id ? progressModule : null,
        },
        lessons: base.lessons,
      },
      importUsers: { findMemberById: async (_tenantId, id) => id === member.id ? member : null },
    });
    const response = await app.request(API_PATHS.m2mImportProgress, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        datasetVersion: 'together-import/v1',
        records: [{
          importKey: 'progress-source',
          memberKey: member.id,
          courseKey: progressCourse.id,
          completedLessonKeys: [progressLesson.id],
          updatedAt: '1998-08-10T00:00:00.000Z',
        }],
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { results: [{ importKey: 'progress-source', action: 'created' }] },
    });
    expect(userMutations[0]).toMatchObject({
      kind: 'progress',
      resource: { completedLessonIds: ['lesson-native'], courseId: 'course-native' },
    });
  });
});

describe('marketing HTTP surfaces', () => {
  it('returns redacted auth sends and forwards the normalized recipient filter', async () => {
    const marketing = marketingDeps();
    let receivedQuery: unknown;
    marketing.emailSends.listPage = async (_tenantId, query) => {
      receivedQuery = query;
      return {
        sends: [{
          id: 'auth-send-1',
          tenantId: 't-acme',
          kind: 'transactional',
          recipient: 'member@example.test',
          sourceKind: 'auth-email-verification',
          subject: 'auth-email-verification',
          source: 'auth-email-verification',
          sourceApp: null,
          status: 'sent',
          skipReason: null,
          failureCode: null,
          failureMessage: null,
          deliveryStatus: null,
          deliveryOccurredAt: null,
          campaignId: null,
          campaignName: null,
          sesMessageId: 'provider-auth-1',
          transport: 'platform',
          createdAt: '1998-07-22T10:00:00.000Z',
          sentAt: '1998-07-22T10:00:03.000Z',
        }],
        nextCursor: null,
      };
    };

    const response = await scopedApp('staff', { marketing }).request(
      `${API_PATHS.emailSends}?recipient=%20MEMBER%40example.test%20&transport=platform`,
      { headers: { host: 'acme.localhost:48730' } },
    );

    expect(response.status).toBe(200);
    expect(receivedQuery).toEqual({
      recipient: 'member@example.test',
      transport: 'platform',
      limit: 25,
    });
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        sends: [{
          sourceKind: 'auth-email-verification',
          subject: 'auth-email-verification',
          transport: 'platform',
        }],
      },
    });
  });

  it.each<TenantApiKeyScope>(['enrollment', 'transactional', 'import:content', 'import:users'])(
    'denies %s keys before marketing repository access or side effects',
    async (scope) => {
      const marketing = marketingDeps();
      const accesses = [
        vi.spyOn(marketing.suppressions, 'list'),
        vi.spyOn(marketing.hmac, 'compute'),
        vi.spyOn(marketing.campaigns, 'list'),
        vi.spyOn(marketing.campaigns, 'findById'),
        vi.spyOn(marketing.campaigns, 'create'),
        vi.spyOn(marketing.campaignSends, 'listPage'),
        vi.spyOn(marketing.campaignSends, 'findById'),
        vi.spyOn(marketing.campaignSends, 'findForApi'),
        vi.spyOn(marketing.campaignSends, 'claimRecipient'),
        vi.spyOn(marketing.events, 'listByRef'),
        vi.spyOn(marketing.events, 'append'),
        vi.spyOn(marketing.definitions, 'list'),
        vi.spyOn(marketing.definitions, 'listVersions'),
        vi.spyOn(marketing.definitions, 'findById'),
        vi.spyOn(marketing.layouts, 'list'),
        vi.spyOn(marketing.idempotency, 'claim'),
        vi.spyOn(marketing.idempotency, 'release'),
        vi.spyOn(marketing.marketingSes, 'send'),
      ];
      const app = marketingApp(marketing, undefined, [scope]);
      const headers = { host: 'acme.localhost:48730', 'x-api-key': 'marketing-key' };
      for (const path of [
        'suppressions?email=member@example.test',
        'messages',
        'messages?campaignKey=campaign-1',
        'messages/send-1',
        'consent-definitions',
        'templates',
      ]) {
        const response = await app.request(`/api/m2m/marketing/${path}`, { headers });
        expect(response.status, path).toBe(403);
        expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
      for (const idempotencyHeaders of [{}, { 'Idempotency-Key': 'forbidden-send' }]) {
        for (const content of [
          { subject: 'News', bodyHtml: '<p>News</p>' },
          { templateId: 'template-1' },
        ]) {
          const response = await app.request('/api/m2m/marketing/messages', {
            method: 'POST',
            headers: { ...headers, ...idempotencyHeaders, 'content-type': 'application/json' },
            body: JSON.stringify({ messages: [{
              to: 'member@example.test', consentDefinitionId: 'definition-1',
              campaignKey: 'forbidden-campaign', ...content,
            }] }),
          });
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        }
      }
      for (const access of accesses) expect(access).not.toHaveBeenCalled();
    },
  );

  it.each<{ scopes: TenantApiKey['scopes'] }>([{ scopes: null }, { scopes: ['marketing'] }])(
    'allows suppression and message reads with $scopes scopes',
    async ({ scopes }) => {
      const marketing = marketingDeps();
      const suppressions = vi.spyOn(marketing.suppressions, 'list');
      const sends = vi.spyOn(marketing.campaignSends, 'listPage');
      const app = marketingApp(marketing, undefined, scopes);
      const headers = { host: 'acme.localhost:48730', 'x-api-key': 'marketing-key' };
      for (const path of ['suppressions', 'messages']) {
        const response = await app.request(`/api/m2m/marketing/${path}`, { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ ok: true });
      }
      expect(suppressions).toHaveBeenCalledWith('t-acme', { limit: 50 });
      expect(sends).toHaveBeenCalledWith('t-acme', { limit: 50 }, marketing.hmac);
    },
  );

  it('rejects staff sessions on machine-only marketing edges', async () => {
    const marketing = marketingDeps();
    const app = scopedApp('staff', { marketing });
    const tenantHeaders = { host: 'acme.localhost:48730' };

    expect((await app.request('/api/internal/marketing/tick', {
      method: 'GET',
      headers: tenantHeaders,
    })).status).toBe(401);
    expect((await app.request('/api/internal/marketing/tick', {
      method: 'POST',
      headers: { ...tenantHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 't-acme', campaignId: 'campaign-1' }),
    })).status).toBe(401);
    expect((await app.request('/api/m2m/marketing/messages', {
      method: 'GET',
      headers: tenantHeaders,
    })).status).toBe(401);
    expect((await app.request('/api/m2m/marketing/messages', {
      method: 'POST',
      headers: { ...tenantHeaders, 'content-type': 'application/json' },
      body: '{}',
    })).status).toBe(401);
  });

  it('returns the same SES webhook response regardless of session scope', async () => {
    const request = async (scope: 'none' | 'member' | 'staff') => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
        tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
        replyTo: null, identityVerifiedAt: '1998-07-22T00:00:00.000Z', identityCheckedAt: null,
        identityCheckError: null, configurationSet: null, snsTopicArn: 'topic',
        snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
        trackingEnabled: false, autoPauseOnCritical: false, webhookToken: 'webhook-token',
        quotaRatePerSec: 10, quotaDaily: 1000, quotaSentLast24Hours: 0,
        quotaRefreshedAt: '1998-07-22T00:00:00.000Z', inSandbox: false,
        webhookVerifiedAt: null, footerLegalName: 'Acme', footerAddress: 'Warsaw',
        broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
      }]);
      const response = await scopedApp(scope, { marketing }).request(
        '/api/webhooks/ses/webhook-token',
        { method: 'POST', headers: { host: 'acme.localhost:48730' }, body: '{}' },
      );
      return { status: response.status, body: await response.json() };
    };

    const [anonymous, member, staff] = await Promise.all([
      request('none'),
      request('member'),
      request('staff'),
    ]);
    expect(anonymous).toEqual({
      status: 200,
      body: { ok: true, data: { received: true } },
    });
    expect(member).toEqual(anonymous);
    expect(staff).toEqual(anonymous);
  });

  it('denies staff-only capabilities to an authenticated API-key context', async () => {
    const configured = deps();
    configured.tenantApiKeys = {
      listByTenant: async () => [],
      create: async () => undefined,
      findActiveByHash: async (tenantId, hash) => tenantId === acme.id && hash === 'hash:marketing-key' ? {
        id: 'api-key-1', tenantId, name: 'Marketing', keyHash: hash,
        scopes: null,
        createdAt: '1998-07-22T00:00:00.000Z', expiresAt: null, revokedAt: null,
      } : null,
      revoke: async () => null,
    };
    const authenticated = await authenticateMarketingApiKey(new Headers({
      host: 'acme.localhost:48730',
      'x-api-key': 'marketing-key',
    }), configured);
    expect(authenticated.ok).toBe(true);
    if (!authenticated.ok) return;
    expect(authenticated.value.ctx.capabilities).toEqual(capabilitiesForPrincipal('api-key'));
    expect(authorize(authenticated.value.ctx, 'marketing:campaign:write')).toMatchObject({ code: 'forbidden' });
  });

  it('runs the due-campaign and retention scan only for the configured cron bearer', async () => {
    const marketing = marketingDeps();
    const triggers: string[] = [];
    marketing.dispatchScheduledMarketing = async (trigger) => {
      triggers.push(trigger);
      return ok({
        campaignsDispatched: 2,
        retentionTenantsProcessed: 3,
        identityChecksPerformed: 4,
        reputationAlertsSent: 5,
      });
    };
    const app = marketingApp(marketing);
    expect((await app.request('/api/internal/marketing/tick')).status).toBe(401);
    const response = await app.request('/api/internal/marketing/tick', {
      headers: { authorization: 'Bearer test-marketing-cron-secret' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        campaignsDispatched: 2,
        retentionTenantsProcessed: 3,
        identityChecksPerformed: 4,
        reputationAlertsSent: 5,
      },
    });
    expect(triggers).toEqual(['cron']);
  });

  it('answers the cron with 2xx and the tenant errors when only tenant configuration is missing', async () => {
    const marketing = marketingDeps();
    const tenantErrors = [{ tenantId: 't-acme', step: 'campaign' as const, code: 'ses_not_configured' as const, message: 'Tenant SES is not configured' }];
    marketing.dispatchScheduledMarketing = async () => ok({
      campaignsDispatched: 1,
      retentionTenantsProcessed: 0,
      identityChecksPerformed: 0,
      reputationAlertsSent: 0,
      tenantErrors,
    });
    const configurationGap = await marketingApp(marketing).request('/api/internal/marketing/tick', {
      headers: { authorization: 'Bearer test-marketing-cron-secret' },
    });
    expect(configurationGap.status).toBe(200);
    expect(await configurationGap.json()).toMatchObject({ ok: true, data: { tenantErrors } });

    marketing.dispatchScheduledMarketing = async () => err(internal('database unavailable'));
    const platformFailure = await marketingApp(marketing).request('/api/internal/marketing/tick', {
      headers: { authorization: 'Bearer test-marketing-cron-secret' },
    });
    expect(platformFailure.status).toBe(500);
  });

  it.each<{ scopes: TenantApiKey['scopes'] }>([{ scopes: null }, { scopes: ['marketing'] }])('authenticates automation routes with the tenant API key and releases invalid idempotency claims ($scopes)', async ({ scopes }) => {
    const marketing = marketingDeps();
    marketing.layouts = new InMemoryEmailLayoutRepository([{
      id: 'layout-1', tenantId: 't-acme', name: 'Default', bodyHtml: '<main>{{{content}}}</main>',
      createdAt: '1998-07-22T00:00:00.000Z', updatedAt: '1998-07-22T00:00:00.000Z',
    }]);
    const app = marketingApp(marketing, undefined, scopes);
    const headers = { host: 'acme.localhost:48730', 'x-api-key': 'marketing-key' };
    const templates = await app.request('/api/m2m/marketing/templates', { headers });
    expect(templates.status).toBe(200);
    expect(await templates.json()).toMatchObject({
      ok: true,
      data: { layouts: [{ id: 'layout-1', name: 'Default' }] },
    });
    expect((await app.request('/api/m2m/marketing/templates', { headers: { host: headers.host } })).status).toBe(401);
    const invalid = { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'same', 'content-type': 'application/json' }, body: '{}' };
    expect((await app.request('/api/m2m/marketing/messages', invalid)).status).toBe(400);
    expect((await app.request('/api/m2m/marketing/messages', invalid)).status).toBe(400);
  });

  it('accepts transactional M2M mail and replays the original outbox id', async () => {
    const { app, marketing, outbox } = transactionalM2mApp();
    const request = {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        'x-api-key': 'transactional-key',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        to: 'buyer@example.test',
        subject: 'Receipt',
        text: 'Paid',
        idempotencyKey: 'order-1',
      }),
    };
    const first = await app.request('/api/m2m/transactional/messages', request);
    expect(first.status).toBe(202);
    const firstBody = z.object({
      ok: z.literal(true),
      data: z.object({ messageId: z.string().min(1), statusUrl: z.string().min(1) }),
    }).parse(await first.json());
    expect(firstBody).toMatchObject({
      ok: true,
      data: { statusUrl: expect.stringMatching(/^\/api\/m2m\/transactional\/messages\//) },
    });
    const messageId = firstBody.data.messageId;
    marketing.emailSends.findById = async () => ({
      id: messageId,
      tenantId: 't-acme',
      kind: 'transactional',
      recipient: 'buyer@example.test',
      subject: 'Receipt',
      sourceKind: 'm2m-transactional',
      source: 'm2m-transactional',
      sourceApp: 'orders-app',
      status: 'queued',
      skipReason: null,
      failureCode: null,
      failureMessage: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      campaignId: null,
      campaignName: null,
      sesMessageId: null,
      transport: 'platform',
      createdAt: '1998-08-10T00:00:00.000Z',
      sentAt: null,
    });
    const status = await app.request(`/api/m2m/transactional/messages/${encodeURIComponent(messageId)}`, {
      headers: { host: 'acme.localhost:48730', 'x-api-key': 'transactional-key' },
    });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      ok: true,
      data: { send: { id: messageId, sourceApp: 'orders-app' }, events: [{ type: 'queued' }] },
    });
    const otherAppStatus = await app.request(`/api/m2m/transactional/messages/${encodeURIComponent(messageId)}`, {
      headers: { host: 'acme.localhost:48730', 'x-api-key': 'other-transactional-key' },
    });
    expect(otherAppStatus.status).toBe(404);
    const replay = await app.request('/api/m2m/transactional/messages', request);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);
    expect(outbox.items).toHaveLength(1);
    expect(outbox.items[0]).toMatchObject({ sourceApp: 'orders-app', tenantTransportRequired: true });
  });

  it.each([
    { options: { scopes: ['enrollment'] as const }, status: 403, code: 'forbidden' },
    { options: { transport: false }, status: 412, code: 'integration_not_configured' },
  ])('rejects transactional M2M mail when its prerequisite is missing', async ({ options, status, code }) => {
    const { app, outbox } = transactionalM2mApp(options);
    const response = await app.request('/api/m2m/transactional/messages', {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        'x-api-key': 'transactional-key',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        to: 'buyer@example.test',
        subject: 'Receipt',
        text: 'Paid',
        idempotencyKey: 'order-1',
      }),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ ok: false, error: { code } });
    expect(outbox.items).toHaveLength(0);
  });

  it('returns suppression details and rate-limit Retry-After for transactional M2M mail', async () => {
    const suppressed = transactionalM2mApp();
    await suppressed.marketing.suppressions.record('t-acme', {
      id: 'suppression-1',
      tenantId: 't-acme',
      email: 'buyer@example.test',
      emailHmac: 't-acme:buyer@example.test',
      reason: 'complaint',
      sourceRef: null,
      meta: null,
      createdAt: '1998-08-10T00:00:00.000Z',
      liftedAt: null,
      liftedBy: null,
    });
    const headers = {
      host: 'acme.localhost:48730',
      'x-api-key': 'transactional-key',
      'content-type': 'application/json',
    };
    const body = (idempotencyKey: string) => JSON.stringify({
      to: 'buyer@example.test', subject: 'Receipt', text: 'Paid', idempotencyKey,
    });
    const blocked = await suppressed.app.request('/api/m2m/transactional/messages', {
      method: 'POST', headers, body: body('suppressed-1'),
    });
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({
      ok: false,
      error: { code: 'suppressed', details: { reason: 'complaint' } },
    });
    const limited = transactionalM2mApp({ perMinute: 1 });
    expect((await limited.app.request('/api/m2m/transactional/messages', {
      method: 'POST', headers, body: body('rate-1'),
    })).status).toBe(202);
    const rateLimited = await limited.app.request('/api/m2m/transactional/messages', {
      method: 'POST', headers, body: body('rate-2'),
    });
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it.each([
    [{ host: 'globex.localhost:48730', 'x-api-key': 'marketing-key' }],
    [{ host: 'localhost:48730', 'x-tenant': 'globex', 'x-api-key': 'marketing-key' }],
  ])('rejects a tenant A API key resolved against tenant B', async (headers) => {
    const response = await marketingApp().request('/api/m2m/marketing/messages', { headers });
    expect(response.status).toBe(401);
  });

  it.each<{ scopes: TenantApiKey['scopes'] }>([{ scopes: null }, { scopes: ['marketing'] }])('exposes active consent definitions and ordered message events to API clients ($scopes)', async ({ scopes }) => {
    const marketing = await memberSurfaceMarketing();
    const now = '1998-07-22T00:00:00.000Z';
    await marketing.campaignSends.claimRecipient('t-acme', {
      id: 'send-1',
      tenantId: 't-acme',
      campaignId: null,
      source: 'api',
      memberId: null,
      email: 'member@example.test',
      subject: 'News',
      consentRowId: 'consent-news',
      unsubscribeTokenId: null,
      status: 'sent',
      skipReason: null,
      sesMessageId: 'ses-1',
      deliveryStatus: null,
      deliveryOccurredAt: null,
      idempotencySource: null,
      renderedBodyPurgedAt: null,
      createdAt: now,
      sentAt: now,
    });
    for (const [id, type, meta] of [
      ['event-1', 'queued', null],
      ['event-2', 'accepted', { sesMessageId: 'ses-1' }],
    ] as const) {
      await marketing.events.append('t-acme', emailEventSchema.parse({
        id,
        tenantId: 't-acme',
        mailKind: 'marketing',
        refId: 'send-1',
        type,
        occurredAt: now,
        meta,
        createdAt: now,
      }));
    }
    const headers = { host: 'acme.localhost:48730', 'x-api-key': 'marketing-key' };
    const definitions = await marketingApp(marketing, undefined, scopes).request(
      '/api/m2m/marketing/consent-definitions',
      { headers },
    );
    expect(await definitions.json()).toMatchObject({
      ok: true,
      data: {
        definitions: [{
          id: 'definition-news',
          key: 'product-news',
          kind: 'optional_marketing',
          label: 'Product news',
          doubleOptIn: true,
        }],
      },
    });
    const message = await marketingApp(marketing, undefined, scopes).request(
      '/api/m2m/marketing/messages/send-1',
      { headers },
    );
    expect(await message.json()).toMatchObject({
      ok: true,
      data: { id: 'send-1', events: [{ type: 'queued' }, { type: 'accepted' }] },
    });
  });

  it.each<{ scopes: TenantApiKey['scopes'] }>([{ scopes: null }, { scopes: ['marketing'] }])('builds unsubscribe links from the API key tenant instead of the request host ($scopes)', async ({ scopes }) => {
    const marketing = await memberSurfaceMarketing();
    const sender = new FakeSesMarketingSender();
    marketing.marketingSes = sender;
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: '1998-07-22T00:00:00.000Z', identityCheckedAt: null,
      identityCheckError: null, configurationSet: 'marketing',
      snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false,
      webhookToken: 'webhook-token-123456789012', quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: '1998-07-22T00:00:00.000Z', inSandbox: false,
      webhookVerifiedAt: '1998-07-22T00:00:00.000Z', footerLegalName: 'Acme',
      footerAddress: 'Warsaw', broadcastsEnabled: true,
      reputationAlertStatus: null, reputationAlertedAt: null,
    }]);

    const response = await marketingApp(marketing, undefined, scopes).request('/api/m2m/marketing/messages', {
      method: 'POST',
      headers: {
        host: 'acme.localhost:9999',
        'x-api-key': 'marketing-key',
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
      },
      body: JSON.stringify({ messages: [
        { to: 'member@example.test', consentDefinitionId: 'definition-news', campaignKey: 'news', subject: 'News', bodyHtml: '<p>News</p>' },
      ] }),
    });

    expect(response.status).toBe(202);
    expect(await marketing.campaigns.list('t-acme')).toMatchObject([{ name: 'API: news' }]);
    const claimedPayload = await marketing.marketingOutbox.claim('t-acme', { workerId: 'inspect', now: '1998-07-23T00:00:00.000Z', lockedUntil: '1998-07-23T00:01:00.000Z' });
    expect(sender.sent).toHaveLength(0);
    expect(JSON.stringify(claimedPayload?.payload)).toContain('http://acme.localhost:48730/u/');
    expect(JSON.stringify(claimedPayload?.payload)).not.toContain('acme.localhost:9999');
  });

  it('queues eligible marketing messages while SES capacity is unavailable', async () => {
    const marketing = await memberSurfaceMarketing();
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: '1998-07-22T00:00:00.000Z', identityCheckedAt: null,
      identityCheckError: null, configurationSet: 'marketing',
      snsTopicArn: null, snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false,
      webhookToken: 'webhook-token-123456789012', quotaRatePerSec: 1,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: '1998-07-22T00:00:00.000Z', inSandbox: false,
      webhookVerifiedAt: '1998-07-22T00:00:00.000Z', footerLegalName: 'Acme',
      footerAddress: 'Warsaw', broadcastsEnabled: true,
      reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    const response = await marketingApp(marketing).request('/api/m2m/marketing/messages', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'x-api-key': 'marketing-key', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [
        { to: 'member@example.test', consentDefinitionId: 'definition-news', subject: 'One', bodyHtml: '<p>One</p>' },
        { to: 'member@example.test', consentDefinitionId: 'definition-news', subject: 'Two', bodyHtml: '<p>Two</p>' },
      ] }),
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true, data: { results: [{ status: 'queued' }, { status: 'queued' }] } });
  });

  it('serves the latest published hosted document on the tenant domain', async () => {
    const response = await marketingApp().request('/legal/terms', { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(200);
    const contentSecurityPolicy = response.headers.get('content-security-policy');
    const nonce = /(?:^|; )script-src [^;]*'nonce-([^']+)'/.exec(contentSecurityPolicy ?? '')?.[1];
    const body = await response.text();
    expect(body).toContain('Immutable terms');
    expect(body).toContain('<p class="document-version"><a href="/legal/terms/v/1">Version 1 · published July 22, 1998</a></p>');
    expect(body).not.toContain('class="languages"');
    expect(nonce).toBeDefined();
    expect(body).toContain('--bg:#F7F4EF;--surface:#FFFFFF;--muted-surface:#F4F4F2;--pressed:#ECEBE9;--ink:#1B1A18');
    expect(body).not.toContain('together-theme-mode');
  });

  it('serves a permanent legal version in the workspace language with a link to the newer current one', async () => {
    const marketing = marketingDeps();
    const document = { id: 'document-1', tenantId: 't-acme', slug: 'terms', title: 'Terms', status: 'published' as const, createdAt: '1998-07-22T00:00:00.000Z', updatedAt: '1998-07-22T00:00:00.000Z' };
    const version = (number: number, publishedAt: string) => ({
      id: `version-${String(number)}`, tenantId: 't-acme', documentId: 'document-1', version: number,
      content: `Terms version ${String(number)}`, publishedAt, createdAt: publishedAt, createdBy: 'staff',
    });
    marketing.documents = {
      ...marketing.documents,
      findLatestPublished: async () => ({ document, version: version(2, '1998-08-01T00:00:00.000Z') }),
      findPublishedVersion: async (_tenantId, _slug, number) => number === 1 ? { document, version: version(1, '1998-07-22T00:00:00.000Z') } : null,
    };
    const response = await marketingApp(marketing).request('/legal/terms/v/1?lang=pl', { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('lang="en"');
    expect(body).toContain('Terms version 1');
    expect(body).toContain('<p class="notice">Version 1, published July 22, 1998. This version will not change. <a href="/legal/terms">View the current version</a></p>');
    expect(body).not.toContain('class="languages"');
  });

  it('renders member preferences without mutating GET and returns a human confirmation after POST', async () => {
    const marketing = await memberSurfaceMarketing();
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const app = marketingApp(marketing);
    const get = await app.request('/u/unsubscribe_token_123456789012345?lang=en', {
      headers: { host: 'acme.localhost:48730' },
    });
    expect(get.status).toBe(200);
    expect(await get.text()).toContain('Product news');
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
    const post = await app.request('/u/unsubscribe_token_123456789012345/confirm?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain('Unsubscribe confirmed');
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).at(-1)?.status).toBe('withdrawn');
  });

  it('posts the rendered preference presence field through the public route', async () => {
    const marketing = await memberSurfaceMarketing();
    const app = marketingApp(marketing);
    const get = await app.request('/u/unsubscribe_token_123456789012345?lang=en', {
      headers: { host: 'acme.localhost:48730' },
    });
    const page = await get.text();
    expect(page).toContain('name="present-consent" value="definition-news"');
    expect(page).toContain('name="consent" value="definition-news" checked');

    const post = await app.request('/u/unsubscribe_token_123456789012345/preferences?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'present-consent': 'definition-news' }),
    });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain('Preferences saved');
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test'))
      .map((row) => row.status)).toEqual(['confirmed', 'withdrawn']);
  });

  it.each([
    ['a JSON object', 'application/json', JSON.stringify({ 'present-consent': 'definition-news' })],
    ['a JSON array', 'application/json; charset=utf-8', '["definition-news"]'],
    ['a JSON string', 'application/json', '"definition-news"'],
    ['a JSON number', 'application/json', '7'],
    ['malformed JSON', 'application/json', '{"present-consent":'],
    ['an empty JSON body', 'application/json', ''],
    ['plain text', 'text/plain', 'present-consent=definition-news'],
    ['an empty body without a content type', null, null],
  ])('refuses %s posted to the preferences route as an unsupported media type for every token', async (_name, contentType, body) => {
    const marketing = await memberSurfaceMarketing();
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const app = marketingApp(marketing);
    for (const token of ['unsubscribe_token_123456789012345', 'missing_token_1234567890123456']) {
      const response = await app.request(`/u/${token}/preferences?lang=en`, {
        method: 'POST',
        headers: { host: 'acme.localhost:48730', ...(contentType === null ? {} : { 'content-type': contentType }) },
        body,
      });
      expect(response.status).toBe(415);
      expect(await response.text()).toBe('');
    }
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
  });

  it.each([
    ['without a boundary', 'multipart/form-data', 'present-consent=definition-news'],
    ['cut off before its end', 'multipart/form-data; boundary=part', '--part\r\nContent-Disposition: form-data; name="present-consent"\r\n\r\ndefinition-news'],
    ['with an empty body', 'multipart/form-data; boundary=part', ''],
  ])('answers a multipart preferences post %s with the branded failure page', async (_name, contentType, body) => {
    const marketing = await memberSurfaceMarketing();
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const response = await marketingApp(marketing).request('/u/unsubscribe_token_123456789012345/preferences?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730', 'content-type': contentType }, body,
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    expect(await response.text()).toContain('data-testid="marketing-request-failed"');
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
  });

  it('keeps accepting a multipart preferences form', async () => {
    const marketing = await memberSurfaceMarketing();
    const body = new FormData();
    body.append('present-consent', 'definition-news');
    const response = await marketingApp(marketing).request('/u/unsubscribe_token_123456789012345/preferences?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' }, body,
    });
    expect(response.status).toBe(200);
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test'))
      .map((row) => row.status)).toEqual(['confirmed', 'withdrawn']);
  });

  it('keeps an empty preferences form a save without changes', async () => {
    const marketing = await memberSurfaceMarketing();
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const response = await marketingApp(marketing).request('/u/unsubscribe_token_123456789012345/preferences?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730', 'content-type': 'application/x-www-form-urlencoded' }, body: '',
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Preferences saved');
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
  });

  it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=part'])('keeps the size limit answer for a %s preferences post of undeclared length', async (contentType) => {
    const response = await marketingApp(await memberSurfaceMarketing()).request('/u/unsubscribe_token_123456789012345/preferences', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': contentType, 'transfer-encoding': 'chunked' },
      body: 'x'.repeat(16 * 1024 + 1),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false, error: { code: 'validation', message: `Request body exceeds the ${16 * 1024} byte limit` },
    });
  });

  it('keeps RFC one-click POST empty and requires an idempotent DOI confirmation POST', async () => {
    const marketing = await memberSurfaceMarketing();
    const oneClick = await marketingApp(marketing).request('/u/unsubscribe_token_123456789012345', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(oneClick.status).toBe(200);
    expect(await oneClick.text()).toBe('');
    const confirmationMarketing = await memberSurfaceMarketing();
    const confirmationApp = marketingApp(confirmationMarketing);
    const before = await confirmationMarketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const interstitial = await confirmationApp.request('/marketing/confirm/confirmation_token_123456789012345?lang=en', {
      headers: { host: 'acme.localhost:48730' },
    });
    const interstitialHtml = await interstitial.text();
    expect(interstitialHtml).toContain('Confirm your subscription');
    expect(interstitialHtml).toContain('<button type="submit">Confirm subscription</button>');
    expect(interstitialHtml).toContain('method="post"');
    expect(await confirmationMarketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
    const success = await confirmationApp.request('/marketing/confirm/confirmation_token_123456789012345?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(await success.text()).toContain('You are subscribed');
    const repeated = await confirmationApp.request('/marketing/confirm/confirmation_token_123456789012345?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(await repeated.text()).toContain('You are subscribed');
    const confirmedGet = await confirmationApp.request('/marketing/confirm/confirmation_token_123456789012345?lang=en', {
      headers: { host: 'acme.localhost:48730' },
    });
    expect(await confirmedGet.text()).toContain('You are subscribed');
    const expired = await confirmationApp.request('/marketing/confirm/missing_confirmation_token_123456?lang=en', {
      headers: { host: 'acme.localhost:48730' },
    });
    expect(await expired.text()).toContain('This link is no longer active');
    const expiredPost = await confirmationApp.request('/marketing/confirm/missing_confirmation_token_123456?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(await expiredPost.text()).toContain('This link is no longer active');
  });

  it('answers an unknown unsubscribe token with a branded page on every human route', async () => {
    const app = marketingApp(await memberSurfaceMarketing());
    const headers = { host: 'acme.localhost:48730' };
    const responses = [
      await app.request('/u/missing_token_1234567890123456?lang=en', { headers }),
      await app.request('/u/missing_token_1234567890123456/confirm?lang=en', { method: 'POST', headers }),
      await app.request('/u/missing_token_1234567890123456/all?lang=en', { method: 'POST', headers }),
      await app.request('/u/missing_token_1234567890123456/preferences?lang=en', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ 'present-consent': 'definition-news' }),
      }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      const page = await response.text();
      expect(page).toContain('data-testid="marketing-link-invalid"');
      expect(page).toContain('This link does not work');
      expect(page).toContain('Open the link from the newest email, or contact the sender.');
      expect(page).toContain('<a class="button-link" href="/">Go to the home page</a>');
    }
    const polish = await app.request('/u/missing_token_1234567890123456?lang=pl', { headers });
    const polishPage = await polish.text();
    expect(polishPage).toContain('lang="pl"');
    expect(polishPage).toContain('data-testid="marketing-link-invalid"');
    expect(polishPage).not.toContain('This link does not work');
  });

  it('keeps the one-click unsubscribe answer for mail clients unchanged', async () => {
    const app = marketingApp(await memberSurfaceMarketing());
    const unknown = await app.request('/u/missing_token_1234567890123456', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('content-type')).toBe('application/json');
    expect(await unknown.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const known = await app.request('/u/unsubscribe_token_123456789012345', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(known.status).toBe(200);
    expect(await known.text()).toBe('');
  });

  const suppress = async (marketing: MarketingAppDeps, reason: 'manual' | 'hard_bounce' | 'unsubscribe_global') => {
    await marketing.suppressions.record('t-acme', {
      id: `suppression-member-${reason}`, tenantId: 't-acme', email: 'member@example.test',
      emailHmac: marketing.hmac.compute('t-acme', 'member@example.test'), reason,
      sourceRef: 'unsubscribe-news', meta: null, createdAt: '1998-07-02T00:00:00.000Z', liftedAt: null, liftedBy: null,
    });
  };
  const postPreferences = (app: ReturnType<typeof marketingApp>, fields: Array<[string, string]>) =>
    app.request('/u/unsubscribe_token_123456789012345/preferences?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const preferencePage = async (app: ReturnType<typeof marketingApp>, path = '/u/unsubscribe_token_123456789012345?lang=en') =>
    (await app.request(path, { headers: { host: 'acme.localhost:48730' } })).text();

  it.each(['manual', 'hard_bounce'] as const)('lets a %s-suppressed address withdraw a consent that is still active', async (reason) => {
    const marketing = await memberSurfaceMarketing();
    await suppress(marketing, reason);
    const app = marketingApp(marketing);
    const html = await preferencePage(app);
    expect(html).not.toContain('You are unsubscribed from all marketing emails from Acme.');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/confirm?lang=en">');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/all?lang=en">');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/preferences?lang=en">');
    expect(html).toContain('name="consent" value="definition-news" checked');
    expect(html).toContain('You cannot subscribe again from this page; contact the sender.');
    const kept = await postPreferences(app, [['present-consent', 'definition-news'], ['consent', 'definition-news']]);
    expect(kept.status).toBe(200);
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).map((row) => row.status)).toEqual(['confirmed']);
    const withdrawn = await postPreferences(app, [['present-consent', 'definition-news']]);
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.text()).toContain('Preferences saved');
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).map((row) => row.status)).toEqual(['confirmed', 'withdrawn']);
    const after = await preferencePage(app);
    expect(after).toContain('data-state="unsubscribed-all"');
    expect(after).not.toContain('/u/unsubscribe_token_123456789012345/preferences');
  });

  it('sends a refused re-subscription back to a page that still offers every withdrawal', async () => {
    const marketing = await memberSurfaceMarketing();
    await marketing.definitions.create('t-acme', {
      id: 'definition-events', tenantId: 't-acme', key: 'events', kind: 'optional_marketing',
      channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://acme.test/privacy' },
      status: 'active', createdAt: '1998-07-01T00:00:00.000Z', updatedAt: '1998-07-01T00:00:00.000Z',
    }, {
      id: 'definition-events-v1', tenantId: 't-acme', definitionId: 'definition-events', version: 1,
      label: 'Event announcements', documentVersionRef: { mode: 'url', url: 'https://acme.test/privacy?v=1' },
      createdAt: '1998-07-01T00:00:00.000Z', createdBy: 'staff',
    });
    await suppress(marketing, 'manual');
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const app = marketingApp(marketing);
    const post = await postPreferences(app, [
      ['present-consent', 'definition-news'], ['consent', 'definition-news'],
      ['present-consent', 'definition-events'], ['consent', 'definition-events'],
    ]);
    expect(post.status).toBe(303);
    expect(post.headers.get('location')).toBe('/u/unsubscribe_token_123456789012345?lang=en');
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
    const html = await preferencePage(app, post.headers.get('location') ?? '');
    expect(html).not.toContain('data-state="unsubscribed-all"');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/confirm?lang=en">');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/all?lang=en">');
    expect(html).toContain('<form method="post" action="/u/unsubscribe_token_123456789012345/preferences?lang=en">');
    expect(html).toContain('You cannot subscribe again from this page; contact the sender.');
  });

  it('withdraws the unticked consent of a suppressed address and tells it the new one was not added', async () => {
    const marketing = await memberSurfaceMarketing();
    await marketing.definitions.create('t-acme', {
      id: 'definition-events', tenantId: 't-acme', key: 'events', kind: 'optional_marketing',
      channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://acme.test/privacy' },
      status: 'active', createdAt: '1998-07-01T00:00:00.000Z', updatedAt: '1998-07-01T00:00:00.000Z',
    }, {
      id: 'definition-events-v1', tenantId: 't-acme', definitionId: 'definition-events', version: 1,
      label: 'Event announcements', documentVersionRef: { mode: 'url', url: 'https://acme.test/privacy?v=1' },
      createdAt: '1998-07-01T00:00:00.000Z', createdBy: 'staff',
    });
    await suppress(marketing, 'manual');
    const app = marketingApp(marketing);
    const before = await preferencePage(app);
    expect(before).toContain('name="consent" value="definition-news" checked>');
    expect(before).toContain('name="consent" value="definition-events" disabled>');
    expect(before).not.toContain('data-state="subscriptions-refused"');
    const post = await postPreferences(app, [
      ['present-consent', 'definition-news'],
      ['present-consent', 'definition-events'], ['consent', 'definition-events'],
    ]);
    expect(post.status).toBe(303);
    const location = post.headers.get('location') ?? '';
    expect(location).toBe('/u/unsubscribe_token_123456789012345?lang=en&notice=subscriptions-refused');
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test'))
      .map((row) => [row.definitionId, row.status])).toEqual([['definition-news', 'confirmed'], ['definition-news', 'withdrawn']]);
    const html = await preferencePage(app, location);
    expect(html).toContain('<p class="notice" role="status" data-state="subscriptions-refused">Your unsubscribe choices are saved. The newly selected consents were not added: you cannot subscribe again from this page; contact the sender.</p>');
    expect(html).toContain('You are unsubscribed from all marketing emails from Acme.');
  });

  it('sends a save from an address unsubscribed from everything back to the preference page', async () => {
    const marketing = await memberSurfaceMarketing();
    await marketing.marketingConsents.record('t-acme', {
      id: 'consent-news-withdrawn', tenantId: 't-acme', memberId: null, email: 'member@example.test',
      definitionId: 'definition-news', definitionVersion: 1, wordingSnapshot: 'Product news',
      documentRefSnapshot: { mode: 'url', url: 'https://acme.test/privacy?v=1' }, status: 'withdrawn',
      previousId: 'consent-news', source: 'preference_page', evidence: { collectedAt: '1998-07-02T00:00:00.000Z' },
      occurredAt: '1998-07-02T00:00:00.000Z',
    });
    await suppress(marketing, 'unsubscribe_global');
    const before = await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test');
    const app = marketingApp(marketing);
    const post = await postPreferences(app, [['present-consent', 'definition-news'], ['consent', 'definition-news']]);
    expect(post.status).toBe(303);
    expect(post.headers.get('location')).toBe('/u/unsubscribe_token_123456789012345?lang=en');
    expect(await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test')).toEqual(before);
    const html = await preferencePage(app, post.headers.get('location') ?? '');
    expect(html).toContain('You are unsubscribed from all marketing emails from Acme.');
    expect(html).not.toContain('/u/unsubscribe_token_123456789012345/preferences');
  });

  it('lets a suppressed address withdraw the linked consent after its definition was archived', async () => {
    const marketing = await memberSurfaceMarketing();
    await changeConsentDefinition(marketing.definitions, 't-acme', 'definition-news', { status: 'archived', updatedAt: '1998-07-02T00:00:00.000Z' });
    await suppress(marketing, 'manual');
    const app = marketingApp(marketing);
    const html = await preferencePage(app);
    expect(html).not.toContain('data-state="unsubscribed-all"');
    expect(html).toContain('data-state="consent-link"');
    expect(html).toContain('<p class="fine">You will stop receiving messages from this list.</p><form method="post" action="/u/unsubscribe_token_123456789012345/confirm?lang=en">');
    expect(html).not.toContain('definition-news');
    const confirm = await app.request('/u/unsubscribe_token_123456789012345/confirm?lang=en', {
      method: 'POST', headers: { host: 'acme.localhost:48730' },
    });
    expect(confirm.status).toBe(200);
    expect(await confirm.text()).toContain('Unsubscribe confirmed');
    expect((await marketing.marketingConsents.listByEmail('t-acme', 'member@example.test', 'definition-news'))
      .map((row) => row.status)).toEqual(['confirmed', 'withdrawn']);
  });

  it('answers a missing hosted document or version with a branded page in the workspace language', async () => {
    const app = marketingApp();
    const headers = { host: 'acme.localhost:48730' };
    const cases = [
      { path: '/legal/missing?lang=pl', status: 404 },
      { path: '/legal/terms/v/7?lang=pl', status: 404 },
      { path: '/legal/terms/v/latest?lang=pl', status: 400 },
    ];
    for (const { path, status } of cases) {
      const response = await app.request(path, { headers });
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      const page = await response.text();
      expect(page).toContain('lang="en"');
      expect(page).toContain('data-testid="hosted-legal-not-found"');
      expect(page).toContain('Document not found');
      expect(page).toContain('This document does not exist or has been withdrawn.');
      expect(page).toContain('<a class="button-link" href="/">Go to the home page</a>');
      expect(page).not.toContain('class="languages"');
    }
  });

  it('acknowledges a verified SNS envelope from another tenant topic without processing it', async () => {
    const marketing = marketingDeps();
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: '1998-07-22T00:00:00.000Z', identityCheckedAt: null,
      identityCheckError: null, configurationSet: null,
      snsTopicArn: 'arn:aws:sns:eu-central-1:123:acme',
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null, trackingEnabled: false,
      autoPauseOnCritical: false, webhookToken: 'webhook-token',
      quotaRatePerSec: 10, quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: '1998-07-22T00:00:00.000Z',
      inSandbox: false, webhookVerifiedAt: null, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    marketing.sns = new FakeSnsVerifier(ok({
      type: 'Notification', topicArn: 'arn:aws:sns:eu-central-1:123:other', message: '{}', subscribeUrl: null,
    }));
    const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
      method: 'POST', body: '{}',
    });
    expect(response.status).toBe(200);
  });

  it('records an uncorrelated simulator receipt without prematurely marking application readiness', async () => {
    const marketing = marketingDeps();
    const now = '1998-07-22T00:00:00.000Z';
    const topicArn = 'arn:aws:sns:eu-central-1:123:acme';
    const settings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: now, identityCheckedAt: null, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false, webhookToken: 'webhook-token', quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: now, inSandbox: false,
      webhookVerifiedAt: null, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    marketing.sesSettings = settings;
    marketing.sns = new FakeSnsVerifier(ok({
      type: 'Notification',
      topicArn,
      message: JSON.stringify({
        eventType: 'Bounce',
        mail: { messageId: 'ses-simulator-message', timestamp: now },
        bounce: {
          timestamp: now,
          bounceType: 'Permanent',
          bouncedRecipients: [{ emailAddress: 'bounce@simulator.amazonses.com', status: '5.1.1' }],
        },
      }),
      subscribeUrl: null,
    }));

    const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
      method: 'POST',
      body: JSON.stringify({ Message: JSON.stringify({ eventType: 'Bounce', mail: { messageId: 'ses-simulator-message' }, bounce: { timestamp: now, bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'bounce@simulator.amazonses.com', status: '5.1.1' }] } }) }),
    });

    expect(response.status).toBe(200);
    expect((await settings.findByTenant('t-acme'))?.webhookVerifiedAt).toBeNull();
    expect(await marketing.snsInbox.list('t-acme')).toMatchObject([{ status: 'pending' }]);
  });

  it('preserves bounce diagnostics through durable webhook processing', async () => {
    const marketing = marketingDeps();
    const now = '1998-07-22T00:00:00.000Z';
    const topicArn = 'arn:aws:sns:eu-central-1:123:acme';
    const events = new InMemoryEmailEventRepository();
    const sends = new InMemoryCampaignSendRepository(events);
    await sends.claimRecipient('t-acme', {
      id: 'send-undetermined', runId: null, tenantId: 't-acme', campaignId: 'campaign-1',
      source: 'broadcast', memberId: 'member-1', email: 'member@example.test',
      subject: 'Undetermined bounce', consentRowId: 'consent-1', unsubscribeTokenId: null,
      status: 'sent', skipReason: null, sesMessageId: 'ses-undetermined',
      deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null,
      renderedBodyPurgedAt: null, createdAt: now, sentAt: now,
    });
    marketing.events = events;
    marketing.campaignSends = sends;
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: now, identityCheckedAt: null, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false, webhookToken: 'webhook-token', quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: now, inSandbox: false,
      webhookVerifiedAt: now, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    const message = {
      eventType: 'Bounce',
      mail: { messageId: 'ses-undetermined', timestamp: now },
      bounce: {
        timestamp: now,
        bounceType: 'Undetermined',
        bounceSubType: 'Undetermined',
        bouncedRecipients: [{
          emailAddress: 'member@example.test',
          status: '5.0.0',
          diagnosticCode: 'smtp; 250 automated response',
          action: 'failed',
        }],
      },
    };
    marketing.sns = new FakeSnsVerifier(ok({
      messageId: 'sns-undetermined', type: 'Notification', topicArn,
      message: JSON.stringify(message), subscribeUrl: null,
    }));

    const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
      method: 'POST',
      body: JSON.stringify({ Message: JSON.stringify(message) }),
    });
    const workerDeps = deps();
    const processed = await processMarketingSnsInbox({
      identity: { userId: 'worker', email: 'worker@example.test', name: 'Worker', emailVerified: true, image: null,
        tenantAccess: 'none',
        tenantId: 't-acme', tenantSlug: null, tenantName: null, staffRole: null, memberId: null, memberDisplayName: null,
        memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false },
      capabilities: capabilitiesForPrincipal('webhook'),
    }, { workerId: 'worker', deadlineAt: '1998-07-22T00:00:50.000Z', maxEvents: 10 }, {
      ...marketing, sends: marketing.campaignSends, outbox: workerDeps.emailOutbox,
      credentials: marketing.marketingCredentials, clock: { nowIso: () => now }, ids: workerDeps.ids,
    });

    expect(response.status).toBe(200);
    expect(processed).toEqual(ok({ processed: 1, retried: 0 }));
    expect(await sends.correlateBySesMessageId('t-acme', 'ses-undetermined'))
      .toMatchObject({ deliveryStatus: null, deliveryOccurredAt: null });
    expect((await events.listByRef('t-acme', 'marketing', 'send-undetermined')).at(-1)).toMatchObject({
      type: 'bounced',
      meta: {
        classification: 'unresolved',
        rawProviderPayload: {
          bounce: {
            bounceSubType: 'Undetermined',
            bouncedRecipients: [{
              diagnosticCode: 'smtp; 250 automated response',
              action: 'failed',
            }],
          },
        },
      },
    });
  });

  it('durably records engagement receipts before event application', async () => {
    const marketing = marketingDeps();
    const now = '1998-07-22T00:00:00.000Z';
    const topicArn = 'arn:aws:sns:eu-central-1:123:acme';
    const events = new InMemoryEmailEventRepository();
    const sends = new InMemoryCampaignSendRepository(events);
    await sends.claimRecipient('t-acme', {
      id: 'send-tracked', runId: null, tenantId: 't-acme', campaignId: 'campaign-1',
      source: 'broadcast', memberId: 'member-1', email: 'member@example.test',
      subject: 'Tracked', consentRowId: 'consent-1', unsubscribeTokenId: null,
      status: 'sent', skipReason: null, sesMessageId: 'ses-tracked',
      deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null,
      renderedBodyPurgedAt: null, createdAt: now, sentAt: now,
    });
    marketing.events = events;
    marketing.campaignSends = sends;
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: now, identityCheckedAt: null, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: true, autoPauseOnCritical: false, webhookToken: 'webhook-token', quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: now, inSandbox: false,
      webhookVerifiedAt: now, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    const app = marketingApp(marketing);
    for (const message of [
      {
        eventType: 'Open', mail: { messageId: 'ses-tracked', timestamp: now },
        open: { timestamp: now, ipAddress: '192.0.2.1' },
      },
      {
        eventType: 'Click', mail: { messageId: 'ses-tracked', timestamp: now },
        click: { timestamp: now, link: 'https://acme.test/offer' },
      },
      {
        eventType: 'Open', mail: { messageId: 'ses-unknown', timestamp: now },
        open: { timestamp: now },
      },
    ]) {
      marketing.sns = new FakeSnsVerifier(ok({
        messageId: JSON.stringify(message), type: 'Notification', topicArn, message: JSON.stringify(message), subscribeUrl: null,
      }));
      const response = await app.request('/api/webhooks/ses/webhook-token', { method: 'POST', body: JSON.stringify({ Message: JSON.stringify(message) }) });
      expect(response.status).toBe(200);
    }
    expect(await events.listByRef('t-acme', 'marketing', 'send-tracked')).toEqual([]);
    expect(await marketing.snsInbox.list('t-acme')).toHaveLength(3);
  });

  it('durably records delivery and unsupported event receipts', async () => {
    const marketing = marketingDeps();
    const now = '1998-07-22T00:00:00.000Z';
    const topicArn = 'arn:aws:sns:eu-central-1:123:acme';
    const events = new InMemoryEmailEventRepository();
    const sends = new InMemoryCampaignSendRepository(events);
    await sends.claimRecipient('t-acme', {
      id: 'send-delivery', runId: null, tenantId: 't-acme', campaignId: 'campaign-1',
      source: 'broadcast', memberId: 'member-1', email: 'member@example.test',
      subject: 'Delivery', consentRowId: 'consent-1', unsubscribeTokenId: null,
      status: 'sent', skipReason: null, sesMessageId: 'ses-delivery',
      deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null,
      renderedBodyPurgedAt: null, createdAt: now, sentAt: now,
    });
    marketing.events = events;
    marketing.campaignSends = sends;
    marketing.sesSettings = new InMemoryTenantSesSettingsRepository([{
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: now, identityCheckedAt: null, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: null, snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false, webhookToken: 'webhook-token', quotaRatePerSec: 10,
      quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: now, inSandbox: false,
      webhookVerifiedAt: now, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: true, reputationAlertStatus: null, reputationAlertedAt: null,
    }]);
    const app = marketingApp(marketing);
    for (const message of [
      {
        eventType: 'Delivery', mail: { messageId: 'ses-delivery', timestamp: now },
        delivery: { timestamp: now },
      },
      {
        eventType: 'Send', mail: { messageId: 'ses-delivery', timestamp: now },
        send: {},
      },
    ]) {
      marketing.sns = new FakeSnsVerifier(ok({
        messageId: JSON.stringify(message), type: 'Notification', topicArn, message: JSON.stringify(message), subscribeUrl: null,
      }));
      const response = await app.request('/api/webhooks/ses/webhook-token', { method: 'POST', body: JSON.stringify({ Message: JSON.stringify(message) }) });
      expect(response.status).toBe(200);
    }
    expect(await sends.correlateBySesMessageId('t-acme', 'ses-delivery'))
      .toMatchObject({ deliveryStatus: null });
    expect(await marketing.snsInbox.list('t-acme')).toHaveLength(2);
  });

  describe('SNS webhook diagnostics', () => {
    const topicArn = 'arn:aws:sns:eu-central-1:123:acme';
    const now = '1998-07-22T00:00:00.000Z';
    const snsSettings = (): TenantSesSettings => ({
      tenantId: 't-acme', fromAddress: 'news@acme.test', fromName: 'Acme', identity: 'acme.test',
      replyTo: null, identityVerifiedAt: now, identityCheckedAt: null, identityCheckError: null,
      configurationSet: 'marketing', snsTopicArn: topicArn,
      snsSubscriptionEndpoint: 'https://start.localhost/api/webhooks/ses/webhook-token',
      snsSubscriptionConfirmedAt: null,
      trackingEnabled: false, autoPauseOnCritical: false, webhookToken: 'webhook-token',
      quotaRatePerSec: 10, quotaDaily: 1000, quotaSentLast24Hours: 0, quotaRefreshedAt: now,
      inSandbox: false, webhookVerifiedAt: null, footerLegalName: 'Acme', footerAddress: 'Warsaw',
      broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null,
    });

    it('queues subscription confirmation before attempting the network request', async () => {
      const marketing = marketingDeps();
      const settings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sesSettings = settings;
      marketing.sns = new FakeSnsVerifier(
        ok({ type: 'SubscriptionConfirmation', topicArn, message: '{}', subscribeUrl: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription' }),
        err(integrationUnavailable('SNS confirmation returned HTTP 503')),
      );
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: JSON.stringify({ Message: '{}', SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription' }), headers: { 'x-amz-sns-message-type': 'SubscriptionConfirmation' },
      });

      expect(response.status).toBe(200);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({
        messageType: 'SubscriptionConfirmation',
        outcome: 'recorded',
        errorMessage: null,
      });
      expect((await settings.findByTenant('t-acme'))?.snsSubscriptionConfirmedAt).toBeNull();
      expect(logger.error).not.toHaveBeenCalled();
      expect(await marketing.snsInbox.list('t-acme')).toMatchObject([{ status: 'pending', messageType: 'SubscriptionConfirmation' }]);
    });

    it('persists the confirmed subscription timestamp after processing the durable webhook receipt', async () => {
      const marketing = marketingDeps();
      const settings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sesSettings = settings;
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'SubscriptionConfirmation', topicArn, message: '{}',
        subscribeUrl: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription',
      }));

      const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: JSON.stringify({ Message: '{}', SubscribeURL: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription' }), headers: { 'x-amz-sns-message-type': 'SubscriptionConfirmation' },
      });

      expect(response.status).toBe(200);
      expect((await settings.findByTenant('t-acme'))?.snsSubscriptionConfirmedAt)
        .toBeNull();
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({
        outcome: 'recorded', errorMessage: null,
      });
      const workerDeps = deps();
      const processed = await processMarketingSnsInbox({
        identity: { userId: 'worker', email: 'worker@example.test', name: 'Worker', emailVerified: true, image: null,
          tenantAccess: 'none',
          tenantId: 't-acme', tenantSlug: null, tenantName: null, staffRole: null, memberId: null, memberDisplayName: null,
          memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false },
        capabilities: capabilitiesForPrincipal('webhook'),
      }, { workerId: 'worker', deadlineAt: '1998-07-22T00:00:50.000Z', maxEvents: 10 }, {
        ...marketing, sends: marketing.campaignSends, outbox: workerDeps.emailOutbox,
        credentials: marketing.marketingCredentials, clock: { nowIso: () => now }, ids: workerDeps.ids,
      });
      expect(processed).toEqual(ok({ processed: 1, retried: 0 }));
      expect((await settings.findByTenant('t-acme'))?.snsSubscriptionConfirmedAt).toBe(now);
      expect(await marketing.snsInbox.list('t-acme')).toMatchObject([{ status: 'processed', processedAt: now }]);

    });

    it('returns 500 when the verified receipt cannot be committed', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(ok({ type: 'Notification', topicArn, message: '{}', subscribeUrl: null }));
      marketing.snsInbox.record = async () => { throw new Error('Receipt storage unavailable'); };
      const response = await marketingApp(marketing, { error: vi.fn(), warn: vi.fn() }).request('/api/webhooks/ses/webhook-token', { method: 'POST', body: '{}' });
      expect(response.status).toBe(500);
      expect(await marketing.snsInbox.list('t-acme')).toHaveLength(0);
    });

    it('records a signature_failed diagnostic when the SNS envelope does not verify', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(err(forbidden('Invalid SNS signature')));
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(403);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({
        messageType: 'Notification', outcome: 'signature_failed', errorMessage: 'Invalid SNS signature',
      });
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('outcome=signature_failed'));
    });

    it.each([
      [403, forbidden('SNS signature verification failed: TypeError: fetch failed')],
      [400, validation('Malformed SNS envelope')],
    ] as const)('keeps the cause of a failed SNS verification in the diagnostics and out of the %i answer', async (status, refusal) => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(err(refusal));
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ ok: false, error: { code: refusal.code, message: 'SNS message refused' } });
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({ outcome: 'signature_failed', errorMessage: refusal.message });
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(refusal.message));
    });

    it('logs an unknown token without writing diagnostics into the host tenant', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/other-token', {
        method: 'POST', body: '{}',
        headers: { host: 'acme.localhost:48730', 'x-amz-sns-message-type': 'SubscriptionConfirmation' },
      });

      expect(response.status).toBe(404);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('outcome=unknown_token'));
    });

    it('keeps an unrecognised message type out of the diagnostics row', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(err(forbidden('Invalid SNS signature')));

      await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'x'.repeat(5000) },
      });

      expect(await marketing.snsDeliveries.findByTenant('t-acme'))
        .toMatchObject({ messageType: 'unknown' });
    });

    it('reports the verified envelope type rather than the unverified header', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'SubscriptionConfirmation', topicArn, message: '{}',
        subscribeUrl: 'https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription',
      }));

      await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(await marketing.snsDeliveries.findByTenant('t-acme'))
        .toMatchObject({ messageType: 'SubscriptionConfirmation', outcome: 'recorded' });
    });

    it('logs a topic mismatch that it acknowledges without recording', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'Notification', topicArn: 'arn:aws:sns:eu-central-1:123:other', message: '{}',
        subscribeUrl: null,
      }));
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(200);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('outcome=topic_mismatch'));
    });

    it('records a recorded diagnostic for a verified SES notification', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'Notification', topicArn,
        message: JSON.stringify({
          eventType: 'Bounce',
          mail: { messageId: 'ses-simulator-message', timestamp: now },
          bounce: {
            timestamp: now, bounceType: 'Permanent',
            bouncedRecipients: [{ emailAddress: 'bounce@simulator.amazonses.com', status: '5.1.1' }],
          },
        }),
        subscribeUrl: null,
      }));

      const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(200);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({
        messageType: 'Notification', outcome: 'recorded',
      });
    });

    it('accepts a verified SES notification received on a custom-domain host', async () => {
      const marketing = marketingDeps();
      marketing.sesSettings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'Notification', topicArn,
        message: JSON.stringify({
          eventType: 'Delivery',
          mail: { messageId: 'ses-custom-host-message', timestamp: now },
          delivery: { timestamp: now },
        }),
        subscribeUrl: null,
      }));

      const response = await marketingApp(marketing).request('/api/webhooks/ses/webhook-token', {
        method: 'POST',
        body: '{}',
        headers: { host: 'community.example.test', 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(200);
      expect(await marketing.snsDeliveries.findByTenant('t-acme')).toMatchObject({
        messageType: 'Notification',
        outcome: 'recorded',
      });
      const receipts = await marketing.snsInbox.list('t-acme');
      expect(receipts).toMatchObject([{ status: 'pending' }]);
      expect(readStoredMarketingSesEvents(receipts[0]?.rawBody ?? null, topicArn))
        .toMatchObject([{ kind: 'delivery', messageId: 'ses-custom-host-message', occurredAt: now }]);
    });

    it('refuses a receipt when tenant topic binding disappears', async () => {
      const marketing = marketingDeps();
      const settings = new InMemoryTenantSesSettingsRepository([snsSettings()]);
      marketing.sesSettings = settings;
      vi.spyOn(settings, 'findByTenant').mockResolvedValue(null);
      marketing.sns = new FakeSnsVerifier(ok({
        type: 'Notification', topicArn,
        message: JSON.stringify({
          eventType: 'Delivery',
          mail: { messageId: 'ses-simulator-message', timestamp: now },
          delivery: { timestamp: now },
        }),
        subscribeUrl: null,
      }));
      const logger = { error: vi.fn(), warn: vi.fn() };

      const response = await marketingApp(marketing, logger).request('/api/webhooks/ses/webhook-token', {
        method: 'POST', body: '{}', headers: { 'x-amz-sns-message-type': 'Notification' },
      });

      expect(response.status).toBe(403);
      expect(await marketing.snsInbox.list('t-acme')).toEqual([]);
    });
  });
});

describe('invoice billing correction route', () => {
  const billing = { nip: '5555555555', companyName: 'Example Company', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  const order: NonNullable<LockedInvoiceOrder['order']> = { status: 'paid', billing: { ...billing, address: '' } };
  const failed: Invoice = {
    id: 'failed', tenantId: acme.id, orderId: 'order', provider: 'ifirma', status: 'failed',
    providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: null, issuedAt: null, createdAt: '2026-12-01T10:00:00.000Z',
  };
  const held: Invoice & { ksef: NonNullable<Invoice['ksef']> } = {
    ...failed, id: 'held', provider: 'ksef', status: 'requested',
    ksef: {
      environment: 'test', credentialMode: 'test', schemaSystemCode: 'FA (3)', schemaVersion: '1-0E',
      contextNip: billing.nip, sellerName: 'Example Seller', sellerAddress: 'Main Street 2',
      state: 'held', p2: null, invoiceType: 'VAT', issueDate: null, xmlArtifactKey: null, xmlByteSize: null, xmlSha256: null,
      authConfigVersion: 1, sessionReference: null, invoiceReference: null, ksefNumber: null,
      lastStatusCode: null, lastStatusDescription: null, lastStatusDetails: [], lastStatusExtensions: {},
      lastPolledAt: null, acquisitionAt: null, invoicingAt: null, permanentStorageAt: null, upoArtifactKey: null,
      upoSha256: null, upoRetrievedAt: null, originalSessionReference: null, originalKsefNumber: null,
      lastTransportError: null, retryAt: null, attempt: 0, correlationChecks: 0, version: 0,
    },
  };
  const setup = (scope: Parameters<typeof scopedApp>[0] | 'anonymous', stored: LockedInvoiceOrder['order'] = order, records: Invoice[] = []) => {
    const base = deps();
    const append = vi.fn(base.invoices.appendEvent);
    const check = vi.fn((tenantId: string, orderId: string) => tenantId === acme.id && orderId === 'order');
    let saved: BillingData | undefined;
    const write = vi.fn(async (value: BillingData) => { saved = value; });
    const issue = vi.fn(base.invoicing.issueInvoice);
    const repository: AppDeps['invoices'] = {
      ...base.invoices,
      appendEvent: append,
      withInvoiceOrderLock: async (tenantId, orderId, work) => work({
        order: check(tenantId, orderId) && stored !== null ? { ...stored, billingCorrection: saved } : null,
        invoices: repository,
        numbers: { allocate: async () => { throw new Error('Unexpected invoice number allocation'); } },
        listInvoiceRecords: async () => records,
        writeBillingCorrection: async (_tenantId, value) => write(value),
      }),
    };
    const app = scopedApp(scope === 'anonymous' ? 'none' : scope, { overrides: {
      invoices: repository,
      invoicing: { ...base.invoicing, issueInvoice: issue },
      ...(scope === 'anonymous' ? { authPort: { ...base.authPort, getAuthenticatedUser: async () => null } } : {}),
    } });
    const host = 'acme.localhost:48730';
    const origin = `http://${host}`;
    const post = (body: unknown = billing, orderId = 'order', requestOrigin = origin) => app.request(origin + API_PATHS.orderBillingCorrection.replace(':orderId', orderId), {
      method: 'POST', headers: { host, origin: requestOrigin, cookie: 'session=staff', 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { post, check, write, append, issue };
  };

  it.each(['owner', 'staff'] as const)('saves and audits a replacement without issuing as %s', async (scope) => {
    const h = setup(scope);
    const first = await h.post({ ...billing, address: ' Main Street 1 ' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, data: null });
    expect(h.write).toHaveBeenNthCalledWith(1, billing);
    const replacement = { ...billing, city: 'Example City' };
    expect((await h.post(replacement)).status).toBe(200);
    expect(h.write).toHaveBeenNthCalledWith(2, replacement);
    expect(h.append).toHaveBeenNthCalledWith(2, acme.id, expect.objectContaining({ orderId: 'order', type: 'billing_corrected',
      meta: expect.objectContaining({ actorId: 'user-1', before: expect.objectContaining({ source: 'staff' }), changedFields: ['city'] }),
    }));
    expect(h.issue).not.toHaveBeenCalled();
  });

  it('permits the sole unnumbered held KSeF record', async () => {
    const h = setup('owner', order, [held]);
    expect((await h.post()).status).toBe(200);
    expect(h.append).toHaveBeenCalledWith(acme.id, expect.objectContaining({ invoiceId: held.id }));
  });

  it('permits a sole failed iFirma record after the pre-provider billing check', async () => {
    const h = setup('owner', order, [{ ...failed, error: INVOICE_BILLING_DETAILS_INCOMPLETE }]);
    const response = await h.post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: null });
    expect(h.write).toHaveBeenCalledWith(billing);
    expect(h.append).toHaveBeenCalledWith(acme.id, expect.objectContaining({ type: 'billing_corrected', invoiceId: failed.id }));
    expect(h.issue).not.toHaveBeenCalled();
  });

  it.each([['anonymous', 401], ['none', 403], ['member', 403]] as const)('does not read orders without a permitted session (%s)', async (scope, status) => {
    const h = setup(scope);
    expect((await h.post()).status).toBe(status);
    expect(h.check).not.toHaveBeenCalled();
  });

  it('blocks a cross-origin mutation before reading orders', async () => {
    const h = setup('owner');
    expect((await h.post(billing, 'order', 'https://other.example.test')).status).toBe(403);
    expect(h.check).not.toHaveBeenCalled();
  });

  it('uses tenant-scoped lookup and cannot update an order invisible in the workspace', async () => {
    const h = setup('owner');
    const response = await h.post(billing, 'other-workspace-order');
    expect(response.status).toBe(404);
    expect(h.check).toHaveBeenCalledWith(acme.id, 'other-workspace-order');
    expect(h.write).not.toHaveBeenCalled();
  });

  it.each([
    ['unpaid', { ...order, status: 'pending' }, billing],
    ['refunded', { ...order, status: 'refunded' }, billing],
    ['missing checkout billing', { ...order, billing: null }, billing],
    ['consumer', { ...order, billing: { ...billing, nip: null } }, billing],
    ['missing body NIP', order, { ...billing, nip: null }],
    ['different NIP', order, { ...billing, nip: '5260250274' }],
    ['incomplete address', order, { ...billing, postalCode: '' }],
    ['invalid Polish postal code', order, { ...billing, postalCode: '00001' }],
  ] as const)('rejects %s without writing or auditing', async (_label, stored, input) => {
    const h = setup('owner', stored);
    const response = await h.post(input);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', [failed]],
    ['failed with validation', [{ ...failed, error: 'validation' }]],
    ['failed with uncertain create', [{ ...failed, error: 'provider_create_uncertain' }]],
    ['billing failure with a provider id', [{ ...failed, error: INVOICE_BILLING_DETAILS_INCOMPLETE, providerInvoiceId: 'provider-1' }]],
    ['billing failure with an invoice number', [{ ...failed, error: INVOICE_BILLING_DETAILS_INCOMPLETE, invoiceNumber: 'FV/1' }]],
    ['billing failure with another invoice record', [{ ...failed, error: INVOICE_BILLING_DETAILS_INCOMPLETE }, { ...failed, id: 'other' }]],
    ['issued', [{ ...failed, status: 'issued' }]],
    ['held with a number', [{ ...held, ksef: { ...held.ksef, ksefNumber: 'number' } }]],
    ['held with another invoice record', [held, failed]],
    ['frozen XML', [{ ...held, status: 'queued', ksef: { ...held.ksef, state: 'queued', p2: 'FV/1', issueDate: '2026-12-01', xmlArtifactKey: 'frozen.xml', xmlByteSize: 1, xmlSha256: 'a'.repeat(64) } }]],
  ] as const)('rejects an invoice history containing %s', async (_label, records) => {
    const h = setup('owner', order, [...records]);
    const response = await h.post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
  });
});

describe('KSeF invoice preview', () => {
  const billing = { nip: '1111111111', companyName: 'Corrected Buyer', address: 'Example Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  const order = orderListItemSchema.parse({
    id: 'preview-order', tenantId: acme.id, memberId: 'member-1', productId: 'printed-material', priceId: null,
    kind: 'one_time', status: 'paid', mode: 'test', amountCents: 20519, currency: 'PLN', provider: 'stripe',
    providerObjectIds: {}, couponId: 'coupon-1', couponCode: 'SAVE', discountCents: 2281,
    billing: { ...billing, companyName: 'Original Buyer', address: '' }, billingCorrection: billing,
    createdAt: '2026-12-29T22:00:00.000Z', paidAt: '2026-12-29T23:30:00.000Z',
    memberEmail: 'buyer@example.test', memberName: 'Buyer', productTitle: 'Printed material',
    lines: [
      { productId: 'printed-material', name: 'Printed material', productType: 'physical', quantity: 2, grossCents: 10500, netCents: 10000, vatCents: 500, vatRate: 5, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'download', name: 'Download', productType: 'physical', quantity: 3, grossCents: 12300, netCents: 10000, vatCents: 2300, vatRate: 23, vatExemptionBasis: null, issuedCount: 0 },
    ],
  });
  const year = 2027;
  const placeholder = `PREVIEW/${String(year)}/000000`;
  const fiscalNumber = `FV/${String(year)}/000001`;
  const credentialMaterial = {
    token: 'test-preview-credential-sentinel',
    accessToken: 'test-preview-access-sentinel',
    refreshToken: 'test-preview-refresh-sentinel',
    certificate: 'test-preview-certificate-sentinel',
    privateKey: 'test-preview-private-key-sentinel',
  };
  const setup = (
    scope: Parameters<typeof scopedApp>[0] = 'staff',
    detail = order,
    settings = completeSettings,
    options: { validator?: NonNullable<AppDeps['ksef']>['validator']; credentialsMissing?: boolean; ksefUnavailable?: boolean; crossBorder?: AppDeps['crossBorder'] } = {},
  ) => {
    const base = deps();
    const records: Invoice[] = [];
    const configured = ksefDeps(vi.fn(async () => ok({ processed: false, invoiceId: null, processedCount: 0 })));
    configured.environment = 'production';
    const allocate = vi.fn(async () => ok({ p2: fiscalNumber, sequence: 1 }));
    const secretCrypto: AppDeps['secretCrypto'] = {
      encrypt: (ciphertext) => ({ ciphertext, iv: 'iv', authTag: 'tag' }),
      decrypt: ({ ciphertext }) => ok(ciphertext),
    };
    const readInvoicing = vi.fn<AppDeps['configSources']['readInvoicing']>(async () => ({
      source: 'workspace',
      organizationStatus: null,
      workspaceSettings: settings,
      organizationSettings: null,
      secrets: options.credentialsMissing
        ? {}
        : {
            'ksef.token': secretCrypto.encrypt(credentialMaterial.token),
            'ksef.contextNip': secretCrypto.encrypt('5555555555'),
            'ksef.test.token': secretCrypto.encrypt(credentialMaterial.token),
            'ksef.test.contextNip': secretCrypto.encrypt('5555555555'),
          },
    }));
    const resolve = vi.fn<NonNullable<AppDeps['ksef']>['credentials']['resolve']>(async (tenantId, mode = 'live') => options.credentialsMissing
      ? err(integrationNotConfigured('KSeF credentials are missing'))
      : ok({ tenantId, credentialSlot: mode, contextNip: '5555555555', ...credentialMaterial }));
    const forbiddenCall = vi.fn((): never => { throw new Error('Unexpected provider or invoice persistence operation'); });
    configured.client = {
      validateCredentials: forbiddenCall, openSession: forbiddenCall, submitInvoice: forbiddenCall,
      listSessionInvoices: forbiddenCall, getInvoiceStatus: forbiddenCall, downloadUpo: forbiddenCall,
      verifyDuplicateOriginal: forbiddenCall, closeSession: forbiddenCall,
    };
    configured.artifacts = { findByKey: forbiddenCall, store: forbiddenCall };
    configured.numbers = { allocate };
    configured.credentials = { resolve };
    configured.validator = options.validator ?? createFa3XsdValidator();
    configured.pdf = createKsefInvoicePdf();
    const findById = vi.fn(async (tenantId: string, id: string) => tenantId === detail.tenantId && id === detail.id ? detail : null);
    const readRecords = vi.fn(async (tenantId: string, orderId: string) => records.filter((row) => row.tenantId === tenantId && row.orderId === orderId));
    const create = vi.fn<AppDeps['invoices']['create']>(async (_tenantId, invoice) => { records.push(invoice); return true; });
    const append = vi.fn(base.invoices.appendEvent);
    const save = vi.fn<NonNullable<AppDeps['invoices']['createFrozenKsef']>>(async (_tenantId, invoice) => {
      records.splice(0, records.length, invoice);
      return true;
    });
    const lock = vi.fn();
    const repository: AppDeps['invoices'] = {
      ...base.invoices, create, appendEvent: append, createFrozenKsef: save,
      claimRetry: forbiddenCall, update: forbiddenCall, checkpointKsef: forbiddenCall,
      listInvoiceRecordsByOrder: readRecords,
      findCurrentByOrder: async (tenantId, id) => (await readRecords(tenantId, id))[0] ?? null,
      withInvoiceOrderLock: async (tenantId, orderId, work) => {
        lock(tenantId, orderId);
        return work({ order: await findById(tenantId, orderId), invoices: repository, numbers: { allocate }, listInvoiceRecords: readRecords.bind(null, tenantId, orderId), writeBillingCorrection: forbiddenCall });
      },
    };
    const recordAudit = vi.fn(base.auditEvents.record);
    const app = scopedApp(scope, { overrides: {
      clock: { nowIso: () => '2026-12-31T23:30:00.000Z' }, orderDetails: { findById },
      tenants: { ...base.tenants, findSettings: async () => settings },
      secretCrypto,
      configSources: { ...workspaceOnlyConfigSources, readInvoicing },
      invoices: repository, auditEvents: { ...base.auditEvents, record: recordAudit },
      invoicing: { issueInvoice: forbiddenCall, getInvoiceStatus: forbiddenCall, downloadInvoice: forbiddenCall, testConnection: forbiddenCall },
      payment: { test: forbiddenCall, createCheckoutSession: forbiddenCall, expireCheckoutSession: forbiddenCall, cancelSubscription: forbiddenCall, verifyWebhookEvent: forbiddenCall },
      ...(options.ksefUnavailable ? {} : { ksef: configured }),
      ...(options.crossBorder === undefined ? {} : { crossBorder: options.crossBorder }),
    } });
    const request = (path: string, method = 'GET', id = detail.id, extraHeaders: Record<string, string> = {}) =>
      app.request(path.replace(':orderId', id), { method, headers: { [TENANT_HEADER]: 'acme', ...extraHeaders } });
    const preview = async () => {
      const response = await request(API_PATHS.invoicePreview);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const envelope = envelopeSchema(invoicePreviewOutputSchema).parse(await response.json());
      if (!envelope.ok) throw new Error(envelope.error.message);
      return envelope.data;
    };
    const noInvoiceEffects = () => {
      for (const effect of [create, save, append, allocate, lock, recordAudit, forbiddenCall, configured.dispatch]) {
        expect(effect).not.toHaveBeenCalled();
      }
    };
    return { request, preview, records, create, save, allocate, findById, readRecords, readInvoicing, resolve, noInvoiceEffects, lock };
  };
  const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`, 'u').exec(xml)?.[1];
  const cents = (xml: string, name: string) => Math.round(Number(tag(xml, name)) * 100);

  it('holds every issue, send and preview route to the stored cross-border VAT decision', async () => {
    const euro = { ...order, currency: 'EUR', billing: { ...billing, nip: null, country: 'DE' }, billingCorrection: null };
    const crossBorderSettings = { ...completeSettings, crossBorderVat: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true } } as const;
    const decisions = createOrderVatDecisionsFake({ findOrder: async () => euro });
    decisions.stored.set(euro.id, orderVatDecisionSchema.parse({
      orderId: euro.id, mode: 'test', status: 'manual', decidedAt: '2026-12-30T00:00:00.000Z', taxYear: 2026, taxPointDate: '2026-12-30',
      buyerCountry: 'DE', deliveryCountry: null, currency: 'EUR', exchangeRate: null, lines: [], thresholdNetPlnCents: null,
      thresholdExceeded: false, destinationTaxation: false, settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true }, sellerVatExempt: false, pendingReason: null,
      vies: { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null },
      evidence: [], flags: [], manualReasons: [{ reason: 'tax_point_unclear', lineIndex: null, country: null }], legalBasis: [],
    }));
    const findByOrder = vi.fn(decisions.repository.findByOrder);
    const unexpected = vi.fn((): never => { throw new Error('Unexpected external tax lookup'); });
    const h = setup('staff', euro, crossBorderSettings, { crossBorder: {
      settings: { findSettings: async () => crossBorderSettings },
      decisions: { ...decisions.repository, findByOrder },
      exchangeRates: { midRateBefore: unexpected }, vies: { checkVatNumber: unexpected }, paymentCountry: { cardCountry: unexpected },
    } });
    for (const [path, method] of [[API_PATHS.invoicePreview, 'GET'], [API_PATHS.invoicePreviewPdf, 'GET'], [API_PATHS.invoiceIssue, 'POST'], [API_PATHS.invoiceSend, 'POST']] as const) {
      findByOrder.mockClear();
      const response = await h.request(path, method);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'cross_border_manual_handling' } });
      expect(response.status).toBe(422);
      expect(findByOrder).toHaveBeenCalledWith(acme.id, euro.id);
    }
    expect(unexpected).not.toHaveBeenCalled();
    expect(h.allocate).not.toHaveBeenCalled();
  });

  it('previews the held invoice without writes or provider calls, and matches queued issuance except for P_2', async () => {
    const h = setup('staff', { ...order, mode: 'live' });
    const before = await h.preview();
    expect(h.records).toEqual([]);
    h.noInvoiceEffects();
    expect((await h.request(API_PATHS.invoiceIssue, 'POST')).status).toBe(200);
    const held = structuredClone(h.records);
    expect(held).toMatchObject([{ ksef: { state: 'held', p2: null, xmlArtifactKey: null } }]);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.lock).toHaveBeenCalledOnce();
    h.create.mockClear();
    h.lock.mockClear();
    h.readInvoicing.mockClear();
    const { xml, summary, structural, xsdValid, xsdErrors } = await h.preview();
    expect(xml).toBe(before.xml);
    expect({ structural, xsdValid, xsdErrors }).toEqual({ structural: { ok: true, errors: [] }, xsdValid: true, xsdErrors: [] });
    expect(summary).toMatchObject({
      invoiceNumber: placeholder, issueDate: '2027-01-01', saleDate: '2026-12-30', currency: 'PLN', exemption: null,
      buyer: { nip: billing.nip, name: billing.companyName, addressLine: `${billing.address}, ${billing.postalCode} ${billing.city}` },
      seller: { nip: '5555555555', name: 'Acme Seller', addressLine: '10 Example Street' },
    });
    expect(xml).not.toContain('Original Buyer');
    expect(xml).not.toContain('test-ksef-cron-secret');
    expect(tag(xml, 'P_2')).toBe(summary.invoiceNumber);
    expect(tag(xml, 'P_1')).toBe(summary.issueDate);
    expect(tag(xml, 'P_6')).toBe(summary.saleDate);
    expect(tag(xml, 'KodWaluty')).toBe(summary.currency);
    expect(xml).toContain(`<Nazwa>${summary.buyer.name}</Nazwa>`);
    expect(xml).toContain(`<Nazwa>${summary.seller.name}</Nazwa>`);
    expect(summary.vatTotals).toEqual([[23, '1'], [5, '3']].map(([vatRate, suffix]) => ({
      vatRate, netCents: cents(xml, `P_13_${suffix}`), vatCents: cents(xml, `P_14_${suffix}`),
      grossCents: cents(xml, `P_13_${suffix}`) + cents(xml, `P_14_${suffix}`),
    })));
    expect(summary.totals).toEqual({ netCents: cents(xml, 'P_13_1') + cents(xml, 'P_13_3'), vatCents: cents(xml, 'P_14_1') + cents(xml, 'P_14_3'), grossCents: cents(xml, 'P_15') });
    expect(summary.totals.grossCents).toBe(order.amountCents);
    const xmlLines = [...xml.matchAll(/<FaWiersz>(.*?)<\/FaWiersz>/gu)].map(([row]) => ({
      name: tag(row, 'P_7'), quantity: Number(tag(row, 'P_8B')), unitNet: tag(row, 'P_9A'), netCents: cents(row, 'P_11'), vatRate: Number(tag(row, 'P_12')),
    }));
    expect(summary.positions).toMatchObject(xmlLines);
    expect(summary.positions.filter(({ vatRate }) => vatRate === 23).map(({ quantity }) => quantity)).toEqual([2, 1]);
    expect(summary.positions.find(({ vatRate }) => vatRate === 5)).toMatchObject({ quantity: 2, grossCents: 9450 });
    expect(summary.vatTotals.map(({ grossCents }) => grossCents)).toEqual([11069, 9450]);

    const pdf = await h.request(API_PATHS.invoicePreviewPdf);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toBe('attachment; filename="preview-2027-000000.pdf"');
    const source = new TextDecoder('windows-1250').decode(await pdf.arrayBuffer());
    expect(source).toMatch(/^%PDF-/u);
    expect(source).toContain('PODGL\u0104D - NIE WYS\u0141ANO DO KSeF');
    expect(source).toContain('Data sprzeda\u017Cy: 2026-12-30');
    expect(source).not.toContain('SHA-256');
    expect(source).not.toContain('Wizualizacja');
    expect(source).not.toContain('ksef.mf.gov.pl');
    expect(h.records).toEqual(held);
    h.noInvoiceEffects();
    expect(h.readInvoicing).toHaveBeenCalledTimes(2);
    expect(h.readInvoicing).toHaveBeenCalledWith(acme.id);
    expect(h.readRecords).toHaveBeenCalledWith(acme.id, order.id);

    expect((await h.request(API_PATHS.invoiceSend, 'POST')).status).toBe(200);
    expect(h.allocate).toHaveBeenCalledWith(acme.id, expect.objectContaining({ year, environment: 'production' }));
    expect(h.save.mock.calls[0]?.[3].content).toBe(xml.replace(`<P_2>${placeholder}</P_2>`, `<P_2>${fiscalNumber}</P_2>`));
    for (const route of [API_PATHS.invoicePreview, API_PATHS.invoicePreviewPdf]) expect((await h.request(route)).status).toBe(409);
  });

  it.each([['art_113_1', 'art. 113 ust. 1 ustawy', 'P_19A'], ['other', 'Example exemption basis', 'P_19C']] as const)(
    'matches automatic issuance for %s and reports the XSD-validated XML exemption', async (invoiceExemptionBasisKind, basis, field) => {
      const h = setup('owner', { ...order, paidAt: '2026-12-31T23:10:00.000Z', lines: [] }, {
        ...completeSettings, ksefSubmissionMode: 'automatic', invoiceVatMode: 'exempt', invoiceExemptionBasisKind, invoiceExemptionBasis: basis,
      });
      const { xml, summary, structural, xsdValid } = await h.preview();
      expect(xsdValid).toBe(true);
      expect(structural.ok).toBe(true);
      expect(summary.exemption).toEqual({ field, basis: tag(xml, field) });
      expect(summary.exemption?.basis).toBe(basis);
      expect(summary.saleDate).toBeNull();
      expect(tag(xml, 'P_6')).toBeUndefined();
      expect(summary.vatTotals).toEqual([{ vatRate: 'exempt', netCents: cents(xml, 'P_13_7'), vatCents: 0, grossCents: cents(xml, 'P_15') }]);
      expect(summary.positions).toMatchObject([{ vatRate: 'exempt', vatCents: 0 }]);
      expect(tag(xml, 'P_12')).toBe('zw');
      h.noInvoiceEffects();
      expect(h.readInvoicing).toHaveBeenCalledWith(acme.id);
      expect((await h.request(API_PATHS.invoiceIssue, 'POST')).status).toBe(200);
      expect(h.save.mock.calls[0]?.[3].content).toBe(xml.replace(`<P_2>${placeholder}</P_2>`, `<P_2>${fiscalNumber}</P_2>`));
    },
  );

  it('distinguishes a missing validator from an invalid FA(3) document', async () => {
    const offline = setup('owner', order, completeSettings, { validator: { validate: async () => err(integrationUnavailable('FA(3) XSD validator is unavailable')) } });
    expect(await offline.preview()).toMatchObject({ structural: { ok: true }, xsdValid: null, xsdErrors: ['FA(3) XSD validator is unavailable'] });
    const invalid = setup('owner', order, { ...completeSettings, invoiceSellerName: '' });
    expect(await invalid.preview()).toMatchObject({ structural: { ok: true }, xsdValid: false, xsdErrors: expect.arrayContaining([expect.stringContaining('Nazwa')]) });
  });

  it('only exposes fiscal data and validation status in the raw response', async () => {
    const h = setup();
    const response = await h.request(API_PATHS.invoicePreview);
    expect(response.status).toBe(200);
    const body = await response.text();
    const raw = z.object({ data: z.record(z.string(), z.unknown()) }).passthrough().parse(JSON.parse(body));
    expect(Object.keys(raw).sort()).toEqual(['data', 'ok']);
    expect(Object.keys(raw.data).sort()).toEqual(['structural', 'summary', 'xml', 'xsdErrors', 'xsdValid']);
    const summary = z.record(z.string(), z.unknown()).parse(raw.data['summary']);
    expect(Object.keys(summary).sort()).toEqual(['buyer', 'currency', 'exemption', 'invoiceNumber', 'issueDate', 'positions', 'saleDate', 'seller', 'totals', 'vatTotals']);
    for (const [key, value] of Object.entries(credentialMaterial)) {
      expect(body).not.toContain(`"${key}"`);
      expect(body).not.toContain(value);
    }
    expect(h.readInvoicing).toHaveBeenCalledOnce();
  });

  it.each([API_PATHS.invoicePreview, API_PATHS.invoicePreviewPdf])('restricts %s to staff in the order workspace', async (route) => {
    const member = setup('member');
    const denied = await member.request(route);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(member.findById).not.toHaveBeenCalled();
    const foreign = setup('owner', { ...order, tenantId: 'another-workspace' });
    const hidden = await foreign.request(route);
    const issue = await foreign.request(API_PATHS.invoiceIssue, 'POST');
    expect(hidden.status).toBe(404);
    expect(issue.status).toBe(404);
    expect(await hidden.json()).toEqual(await issue.json());
    expect(foreign.findById).toHaveBeenCalledWith(acme.id, order.id);
    expect(foreign.readRecords).not.toHaveBeenCalled();
  });

  it.each([API_PATHS.invoicePreview, API_PATHS.invoicePreviewPdf].flatMap((route) => [
    { route, kind: 'an encoded NUL', id: 'order%00id', lookups: [[acme.id, 'order%00id']] },
    { route, kind: 'a 300-character ID', id: 'x'.repeat(300), lookups: [] },
  ]))('returns not found on $route with $kind', async ({ route, id, lookups }) => {
    const findById = vi.fn(async (_tenantId: string, orderId: string) => {
      if (orderId.includes('\u0000')) throw new Error('Unsupported character in PostgreSQL text');
      return null;
    });
    const app = scopedApp('staff', { overrides: { orderDetails: { findById } } });
    const response = await app.request(route.replace(':orderId', id), { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(findById.mock.calls).toEqual(lookups);
  });

  it.each([API_PATHS.invoicePreview, API_PATHS.invoicePreviewPdf])('returns the refusal codes on %s without effects', async (route) => {
    const cases = [
      [setup('owner', { ...order, status: 'pending' }), 400, 'validation'],
      [setup('owner', { ...order, cancelReason: 'out_of_stock' }), 409, 'conflict'],
      [setup('owner', { ...order, currency: 'EUR' }), 400, 'validation'],
      [setup('owner', { ...order, billingCorrection: null }), 400, 'validation'],
      [setup('owner', order, { ...completeSettings, invoicingProvider: null }), 412, 'integration_not_configured'],
      [setup('owner', order, { ...completeSettings, invoicingProvider: 'ifirma' }), 400, 'validation'],
      [setup('owner', { ...order, mode: 'live' }, { ...completeSettings, invoicingProvider: 'ifirma' }), 412, 'integration_not_configured'],
      [setup('owner', order, completeSettings, { ksefUnavailable: true }), 412, 'integration_not_configured'],
      [setup('owner', order, completeSettings, { credentialsMissing: true }), 412, 'integration_not_configured'],
      [setup('owner', { ...order, lines: [] }, { ...completeSettings, invoiceVatMode: 'exempt', invoiceExemptionBasis: null }), 422, 'invoice_exemption_basis_missing'],
      [setup('owner', { ...order, lines: [] }, { ...completeSettings, invoiceVatMode: null, invoiceVatRatePercent: null }), 400, 'validation'],
      [setup('owner', order, { ...completeSettings, invoiceSellerName: null }), 400, 'validation'],
    ] as const;
    for (const [h, status, code] of cases) {
      const response = await h.request(route);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ ok: false, error: { code } });
      h.noInvoiceEffects();
    }
  });

  it('refuses a held invoice when another record exists', async () => {
    const h = setup();
    expect((await h.request(API_PATHS.invoiceIssue, 'POST')).status).toBe(200);
    const held = h.records[0];
    if (held === undefined) throw new Error('Expected a held invoice');
    h.records.push({ ...held, id: 'prior-failure', status: 'failed' });
    expect((await h.request(API_PATHS.invoicePreview)).status).toBe(409);
    const pdf = await h.request(API_PATHS.invoicePreviewPdf);
    expect(pdf.status).toBe(409);
    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(h.save).not.toHaveBeenCalled();
  });
});

describe('KSeF HTTP surfaces', () => {
  it.each([undefined, 'live', 'test'] as const)('tests the intended credential slot for mode %s', async (mode) => {
    const configured = ksefDeps(async () => ok({ processed: false, invoiceId: null, processedCount: 0 }));
    configured.environment = 'production';
    const resolve = vi.fn(async (_tenantId: string, slot?: 'live' | 'test') => ok({
      tenantId: 't-acme', credentialSlot: slot ?? 'live', token: `${slot}-token`, contextNip: '5555555555',
    }));
    const validateCredentials = vi.fn(async () => ok({ diagnostic: 'Connected' }));
    configured.credentials = { resolve };
    configured.client = { ...configured.client, validateCredentials };
    const app = scopedApp('owner', { overrides: { ksef: configured } });
    const response = await app.request(API_PATHS.ksefTestConnection, {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', ...(mode === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(mode === undefined ? {} : { body: JSON.stringify({ mode }) }),
    });
    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith('t-acme', mode ?? 'live');
    expect(validateCredentials).toHaveBeenCalledWith({
      environment: mode === 'test' ? 'test' : 'production',
      credentials: { tenantId: 't-acme', credentialSlot: mode ?? 'live', token: `${mode ?? 'live'}-token`, contextNip: '5555555555' },
    });
  });

  it('rejects malformed KSeF credential modes before testing credentials', async () => {
    const configured = ksefDeps(async () => ok({ processed: false, invoiceId: null, processedCount: 0 }));
    const resolve = vi.fn(configured.credentials.resolve);
    configured.credentials = { resolve };
    const app = scopedApp('owner', { overrides: { ksef: configured } });
    const response = await app.request(API_PATHS.ksefTestConnection, {
      method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'invalid' }),
    });
    expect(response.status).toBe(400);
    expect(resolve).not.toHaveBeenCalled();
  });


  it.each(['member', 'staff', 'owner'] as const)('checks invoice:write before sending as %s', async (scope) => {
    const findById = vi.fn(async () => null);
    const app = scopedApp(scope, { overrides: { orderDetails: { findById } } });
    const response = await app.request(API_PATHS.invoiceSend.replace(':orderId', 'order-1'), {
      method: 'POST',
      headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(scope === 'member' ? 403 : 404);
    if (scope === 'member') expect(findById).not.toHaveBeenCalled();
  });


  it('runs the durable dispatcher only for the configured cron bearer', async () => {
    const dispatch = vi.fn(async () => ok({
      processed: false,
      invoiceId: null,
      processedCount: 0,
    }));
    const app = ksefApp(dispatch);

    expect((await app.request(API_PATHS.ksefDispatch)).status).toBe(401);
    const response = await app.request(API_PATHS.ksefDispatch, {
      headers: { authorization: 'Bearer test-ksef-cron-secret' },
    });

    expect(response.status).toBe(200);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('purges expired rate-limit windows on the same dispatch run', async () => {
    const purgeExpired = vi.fn(async () => 3);
    const app = ksefApp(
      async () => ok({ processed: false, invoiceId: null, processedCount: 0 }),
      { claim: async () => true, purgeExpired },
    );

    const response = await app.request(API_PATHS.ksefDispatch, {
      headers: { authorization: 'Bearer test-ksef-cron-secret' },
    });

    expect(response.status).toBe(200);
    expect(purgeExpired).toHaveBeenCalledOnce();
  });
});

describe('billing lookup routes', () => {
  const nip = '0000000000';
  const vatSubject = { name: 'Example Company', workingAddress: 'Example Street 12, 00-916 Warsaw' };
  const billing = { companyName: 'Example Company', address: 'Example Street 12', postalCode: '00-916', city: 'Warsaw', country: 'PL' };

  const now = '2026-03-29T12:00:00.000Z';
  const order = orderListItemSchema.parse({
    id: 'order-1', tenantId: acme.id, memberId: 'member-1', productId: 'product-1', priceId: null,
    kind: 'one_time', status: 'paid', mode: 'live', amountCents: 5000, currency: 'PLN', provider: 'stripe',
    providerObjectIds: {}, couponId: null, discountCents: 0, billing: { ...billing, nip },
    createdAt: now, memberEmail: 'buyer@example.test', memberName: null, productTitle: 'Example Product', couponCode: null,
  });
  const foreignOrder = { ...order, tenantId: globex.id, id: 'order-2' };
  const issued: Invoice = {
    id: 'invoice-1', tenantId: order.tenantId, orderId: order.id, provider: 'ifirma', status: 'issued',
    providerInvoiceId: 'provider-1', invoiceNumber: 'FV/1', pdfUrl: null, error: null, issuedAt: now, createdAt: now,
  };
  const retryableInvoice: Invoice = {
    ...issued, status: 'failed', providerInvoiceId: null, invoiceNumber: null, issuedAt: null, error: INVOICE_BILLING_DETAILS_INCOMPLETE,
  };
  const totalKey = 'vat-register:daily:platform:2026-03-29';
  const third: Tenant = { ...globex, id: 't-third', slug: 'third', name: 'Third' };

  const setup = (localOrder = order, records: Invoice[] = []) => {
    const counts = new Map<string, number>();
    const claim = vi.fn<AppDeps['rateLimitBuckets']['claim']>(async ({ scope, key, limit, windowStartedAt }) => {
      const bucket = `${scope}:${key}:${windowStartedAt}`;
      const previous = counts.get(bucket) ?? 0;
      if (previous >= limit) return false;
      counts.set(bucket, previous + 1);
      return true;
    });
    const base = deps({ tenants: [acme, globex, third], rateLimitBuckets: { claim, purgeExpired: async () => 0 } });
    let instant = Date.parse(now);
    const clock = { nowIso: () => new Date(instant).toISOString() };
    const lookup = vi.fn<VatRegister['lookup']>(async () => ok(vatSubject));
    const findById = vi.fn(async (tenantId: string, id: string) => [localOrder, foreignOrder].find((item) => item.tenantId === tenantId && item.id === id) ?? null);
    const listInvoiceRecordsByOrder = vi.fn(async (tenantId: string, orderId: string) => records.filter((row) => row.tenantId === tenantId && row.orderId === orderId));
    const invoices: AppDeps['invoices'] = {
      ...base.invoices,
      listInvoiceRecordsByOrder,
      withInvoiceOrderLock: async (tenantId, orderId, work) => work({
        order: await findById(tenantId, orderId), invoices, numbers: { allocate: async () => ok({ p2: 'FV/1', sequence: 1 }) },
        listInvoiceRecords: (tenant) => listInvoiceRecordsByOrder(tenant, orderId), writeBillingCorrection: async () => undefined,
      }),
    };
    const overrides = { authTrustedProxyHeader: 'x-client-ip', clock, invoices, orderDetails: { findById },
      billingLookup: { register: { lookup }, buckets: base.rateLimitBuckets, clock },
    };
    const app = buildApp({ ...base, ...overrides });
    const staff = scopedApp('staff', { overrides });
    const post = (tenant = acme.slug, address = '192.0.2.1', input = nip) => app.request(API_PATHS.checkoutBillingLookup, {
      method: 'POST', headers: { [TENANT_HEADER]: tenant, 'x-client-ip': address, 'content-type': 'application/json', origin: 'https://other.example.test' }, body: JSON.stringify({ nip: input }),
    });
    const staffLookup = (id = localOrder.id, subject = staff) => subject.request(API_PATHS.orderBillingLookup.replace(':orderId', id), {
      method: 'POST', headers: { [TENANT_HEADER]: acme.slug, 'content-type': 'application/json' }, body: JSON.stringify({ nip: '0000000001' }),
    });
    return { advanceMinute: () => { instant += 60_000; }, claim, counts, findById, listInvoiceRecordsByOrder, lookup, overrides, post, staff, staffLookup };
  };

  const expectLimited = async (response: Response, retryAfterSeconds: number) => {
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(String(retryAfterSeconds));
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds } } });
  };

  it('requires a workspace and applies the same per-minute address limit across workspaces', async () => {
    const h = setup();
    const unknown = await h.post('unknown');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
    expect((await h.post(acme.slug, '192.0.2.1', '0000000001')).status).toBe(400);
    expect(h.claim).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await h.post();
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
      expect(await response.json()).toEqual({ ok: true, data: billing });
    }
    await expectLimited(await h.post(globex.slug), 60);
    expect((await h.post(globex.slug, '192.0.2.2')).status).toBe(200);
    expect(h.lookup).toHaveBeenCalledTimes(6);
  });

  it('refuses the eleventh checkout lookup from an address on the same day', async () => {
    const h = setup();
    for (let minute = 0; minute < 2; minute += 1) {
      for (let attempt = 0; attempt < 5; attempt += 1) expect((await h.post()).status).toBe(200);
      h.advanceMinute();
    }
    await expectLimited(await h.post(), 35_880);
    expect((await h.post(acme.slug, '192.0.2.2')).status).toBe(200);
    expect(h.lookup).toHaveBeenCalledTimes(11);
  });

  it('keeps twenty lookups for staff of a workspace whose own bucket is not spent after checkout spends its share, and caps the total at eighty', async () => {
    const h = setup();
    for (let minute = 0; minute < 2; minute += 1) {
      for (let address = 1; address <= 6; address += 1) {
        const tenant = address <= 3 ? globex.slug : third.slug;
        for (let attempt = 0; attempt < 5; attempt += 1) expect((await h.post(tenant, `192.0.2.${address}`)).status).toBe(200);
      }
      h.advanceMinute();
    }
    await expectLimited(await h.post(acme.slug, '192.0.2.7'), 35_880);
    for (let attempt = 0; attempt < 20; attempt += 1) expect((await h.staffLookup()).status).toBe(200);
    await expectLimited(await h.staffLookup(), 35_880);
    expect(h.lookup).toHaveBeenCalledTimes(80);
    expect(h.counts.get(`${totalKey}:2026-03-28T23:00:00.000Z`)).toBe(80);
  });

  it('caps each workspace at thirty register lookups a day across staff and checkout', async () => {
    const h = setup();
    for (let attempt = 0; attempt < 30; attempt += 1) expect((await h.staffLookup()).status).toBe(200);
    await expectLimited(await h.staffLookup(), 36_000);
    await expectLimited(await h.post(acme.slug, '192.0.2.8'), 36_000);
    expect((await h.post(globex.slug, '192.0.2.8')).status).toBe(200);
    expect(h.lookup).toHaveBeenCalledTimes(31);
    expect(h.counts.get(`vat-register:tenant:daily:${acme.id}:2026-03-29:2026-03-28T23:00:00.000Z`)).toBe(30);
    expect(h.counts.get(`vat-register:tenant:daily:${globex.id}:2026-03-29:2026-03-28T23:00:00.000Z`)).toBe(1);
    expect(h.counts.get(`${totalKey}:2026-03-28T23:00:00.000Z`)).toBe(31);
  });

  it('tells both routes when to retry after the register refuses with a rate limit', async () => {
    const h = setup();
    h.lookup.mockResolvedValue(err(rateLimited()));
    await expectLimited(await h.post(), 36_000);
    await expectLimited(await h.staffLookup(), 36_000);
    expect(h.lookup).toHaveBeenCalledTimes(2);
  });

  it('rejects members and paid orders in another workspace before claiming any budget', async () => {
    const h = setup();
    expect((await h.staffLookup(order.id, scopedApp('member', { overrides: h.overrides }))).status).toBe(403);
    expect(h.findById).not.toHaveBeenCalled();
    expect((await h.staffLookup(foreignOrder.id)).status).toBe(404);
    expect(h.findById).toHaveBeenCalledExactlyOnceWith(acme.id, foreignOrder.id);
    expect(h.listInvoiceRecordsByOrder).not.toHaveBeenCalled();
    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.counts.size).toBe(0);
  });

  it('uses the saved NIP and charges only the workspace and shared daily budgets for staff', async () => {
    const h = setup(order, [retryableInvoice]);
    const found = await h.staffLookup();
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ ok: true, data: billing });
    expect(h.listInvoiceRecordsByOrder).toHaveBeenCalledExactlyOnceWith(acme.id, order.id);
    expect(h.lookup).toHaveBeenCalledExactlyOnceWith(nip, '2026-03-29');
    expect(h.claim.mock.calls).toEqual([
      [expect.objectContaining({ scope: 'vat-register:tenant:daily', key: `${acme.id}:2026-03-29`, limit: 30 })],
      [expect.objectContaining({ scope: 'vat-register:daily', key: 'platform:2026-03-29', limit: 80 })],
    ]);
  });

  it.each([
    { detail: { ...order, status: 'pending' as const }, records: [], status: 400 },
    { detail: { ...order, billing: null }, records: [], status: 400 },
    { detail: order, records: [issued], status: 409 },
    { detail: order, records: [retryableInvoice, { ...retryableInvoice, id: 'invoice-2' }], status: 409 },
  ])('returns the correction error for an ineligible order without spending budget (HTTP $status)', async ({ detail, records, status }) => {
    const h = setup(detail, records);
    const refused = await h.staffLookup();
    const correction = await h.staff.request(API_PATHS.orderBillingCorrection.replace(':orderId', detail.id), {
      method: 'POST', headers: { [TENANT_HEADER]: acme.slug, 'content-type': 'application/json' }, body: JSON.stringify({ ...billing, nip }),
    });
    expect(refused.status).toBe(status);
    expect(correction.status).toBe(status);
    expect(await refused.json()).toEqual(await correction.json());
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.lookup).not.toHaveBeenCalled();
  });
});

describe('public rate limiting', () => {
  it.each([
    [API_PATHS.authResolve, 'methods'],
    [BETTER_AUTH_MAGIC_LINK_PATH, 'magic-link'],
    [BETTER_AUTH_PASSWORD_SIGN_IN_PATH, 'password'],
  ])('hashes normalized email keys and enforces sign-in budgets at %s', async (path, scope) => {
    const claims: Array<{ scope: string; key: string }> = [];
    const emailScope = scope === 'magic-link' ? 'auth-link:email' : `sign-in:${scope}:email`;
    const app = buildApp(deps({
      rateLimitBuckets: {
        claim: async (input) => {
          claims.push(input);
          return input.scope !== emailScope;
        },
        purgeExpired: async () => 0,
      },
    }));
    const keys: string[] = [];
    for (const email of ['Member@Example.com', 'member@example.com', ' member@example.com ']) {
      claims.length = 0;
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'incorrect-password' }),
      });
      expect(response.status).toBe(429);
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(claims.map((claim) => claim.scope)).toEqual([
        `sign-in:${scope}:ip`,
        ...(scope === 'magic-link' ? ['public-write:ip'] : []),
        emailScope,
      ]);
      const key = claims.at(-1)?.key ?? '';
      expect(key).toMatch(/^[a-f0-9]{64}$/u);
      keys.push(key);
    }
    expect(new Set(keys).size).toBe(1);
  });

  it.each([API_PATHS.authResolve, BETTER_AUTH_MAGIC_LINK_PATH, BETTER_AUTH_PASSWORD_SIGN_IN_PATH])(
    'allows eleven distinct visitors behind one IP at %s with production budgets', async (path) => {
      const counts = new Map<string, number>();
      const configured = deps({
        rateLimitBuckets: {
          claim: async ({ scope, key, limit }) => {
            const bucket = `${scope}:${key}`;
            const count = (counts.get(bucket) ?? 0) + 1;
            counts.set(bucket, count);
            return count <= limit;
          },
          purgeExpired: async () => 0,
        },
      });
      configured.publicRateLimitPolicies = selectPublicRateLimitPolicies({ NODE_ENV: 'production' });
      configured.auth = { ...configured.auth, handler: async () => new Response(null, { status: 200 }) };
      const app = buildApp(configured);
      const responses = await Promise.all(Array.from({ length: 11 }, (_, index) => app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'localhost:48730', origin: 'http://localhost:48730' },
        body: JSON.stringify({ email: `member-${index}@example.com`, password: 'incorrect-password' }),
      })));
      expect(responses.map((response) => response.status)).toEqual(Array.from({ length: 11 }, () => 200));
    },
  );

  it.each([BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_MAGIC_LINK_PATH])(
    'passes only the trusted client address to the auth handler at %s', async (path) => {
      const forwarded: Array<string | null> = [];
      const send = async (trustedProxyHeader: string | null) => {
        const configured = deps();
        configured.authTrustedProxyHeader = trustedProxyHeader;
        configured.auth = {
          ...configured.auth,
          handler: async (request: Request) => {
            forwarded.push(request.headers.get('x-forwarded-for'));
            return new Response(null, { status: 200 });
          },
        };
        const response = await buildApp(configured).request(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: 'localhost:48730',
            origin: 'http://localhost:48730',
            'x-forwarded-for': '198.51.100.1',
            'x-edge-client-ip': '203.0.113.5',
          },
          body: JSON.stringify({ email: 'member@example.com', password: 'incorrect-password' }),
        });
        expect(response.status).toBe(200);
      };
      await send(null);
      await send('x-edge-client-ip');
      expect(forwarded).toEqual([null, '203.0.113.5']);
    },
  );

  const exhausted: AppDeps['rateLimitBuckets'] = {
    claim: async () => false,
    purgeExpired: async () => 0,
  };

  it('answers a per-IP over-limit sign-up form post with a static page that links back to the form and needs no workspace lookup', async () => {
    const configured = deps({
      rateLimitBuckets: { claim: async (input) => input.scope !== 'signup:ip', purgeExpired: async () => 0 },
    });
    const lookups = [
      vi.spyOn(configured.tenantDomains, 'findByDomain'),
      vi.spyOn(configured.tenantDomains, 'findAnyByDomain'),
      vi.spyOn(configured.tenants, 'findById'),
      vi.spyOn(configured.tenants, 'findBySlug'),
      vi.spyOn(configured.tenants, 'findSole'),
      vi.spyOn(configured.tenants, 'findSettings'),
    ];
    const app = buildApp(configured);
    const submit = (contentType: string, body: string, slug = 'newsletter') => app.request(`/api/public/marketing/forms/${slug}/submit?lang=pl`, {
      method: 'POST', headers: { host: 'acme.localhost:48730', 'content-type': contentType }, body,
    });
    const formBody = new URLSearchParams({ email: 'reader@example.org', token: 'form_token_1234567890123456' }).toString();
    const formPost = await submit('application/x-www-form-urlencoded', formBody);
    expect(formPost.status).toBe(429);
    expect(Number(formPost.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(formPost.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    expect(formPost.headers.get('cache-control')).toBe('no-store');
    const html = await formPost.text();
    expect(html).toContain('<html lang="pl" style=');
    expect(html).toContain(`<p class="lede" role="alert">${publicMarketingMessagesPl.signupRateLimited}</p><div class="actions"><a class="button-link" href="/marketing/forms/newsletter?lang=pl">${publicMarketingMessagesPl.signupBackToForm}</a></div>`);
    expect(html).toContain(`<title>${publicMarketingMessagesPl.errorTitlePrefix}${publicMarketingMessagesPl.signupRateLimitedTitle}</title>`);
    expect(html).toContain('status-cue--error');
    expect(html).not.toContain('reader@example.org');
    expect(html).not.toContain('class="brand"');
    for (const slug of ['News%20Letter', '%E0%A4%A', 'news%2F..%2Fother']) {
      const unknownForm = await (await submit('application/x-www-form-urlencoded', formBody, slug)).text();
      expect(unknownForm).toContain(`<p class="lede" role="alert">${publicMarketingMessagesPl.signupRateLimited}</p></div>`);
      expect(unknownForm).not.toContain('class="button-link');
    }
    for (const lookup of lookups) expect(lookup).not.toHaveBeenCalled();
    for (const [contentType, body] of [['application/json', JSON.stringify({ email: 'reader@example.org' })], ['text/plain', '{}']] as const) {
      const rejected = await submit(contentType, body);
      expect(rejected.status).toBe(429);
      expect(rejected.headers.get('content-type')).toBe('application/json');
      expect(await rejected.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    }
  });

  it('adds no workspace lookup to the per-IP over-limit page when the sign-up CORS check read the workspace first', async () => {
    const configured = deps();
    const lookups = [
      vi.spyOn(configured.tenantDomains, 'findByDomain'),
      vi.spyOn(configured.tenantDomains, 'findAnyByDomain'),
      vi.spyOn(configured.tenants, 'findById'),
      vi.spyOn(configured.tenants, 'findBySlug'),
      vi.spyOn(configured.tenants, 'findSole'),
      vi.spyOn(configured.tenants, 'findSettings'),
    ];
    const lookupCount = () => lookups.reduce((total, lookup) => total + lookup.mock.calls.length, 0);
    const forms = new InMemoryMarketingSignupFormRepository();
    forms.forms.push({
      id: 'form-1', tenantId: acme.id, slug: 'newsletter', name: 'Newsletter', consentDefinitionId: 'newsletter',
      consentVersion: { id: 'newsletter-v1', tenantId: acme.id, definitionId: 'newsletter', version: 1, label: 'the monthly newsletter', documentVersionRef: { mode: 'url', url: 'https://studio.example.org/privacy' }, createdAt: '2026-07-01T00:00:00.000Z', createdBy: null },
      listId: null, tags: [], collectName: false, successText: { en: 'Thank you', pl: 'Thank you' },
      redirectUrl: null, allowedOrigins: ['https://studio.example.org'], token: 'form_token_1234567890123456', status: 'active', revision: 1,
      createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z',
    });
    const formLookup = vi.spyOn(forms, 'findBySlug');
    configured.marketingSignup = {
      dispatchEmail: () => undefined,
      forms,
      transaction: { run: async () => { throw new Error('An over-limit submission must not open a transaction'); } },
      clock: { nowIso: () => '2026-07-01T00:00:00.000Z' },
      ids: { nextId: () => 'id-1' },
      tokens: { nextToken: () => 'token-1' },
      hmac: { compute: () => 'hash' },
    };
    let lookupsBeforeLimiter: number | null = null;
    let formLookupsBeforeLimiter: number | null = null;
    configured.rateLimitBuckets = {
      claim: async (input) => {
        lookupsBeforeLimiter ??= lookupCount();
        formLookupsBeforeLimiter ??= formLookup.mock.calls.length;
        return input.scope !== 'signup:ip';
      },
      purgeExpired: async () => 0,
    };
    const app = buildApp(configured);
    const response = await app.request('/api/public/marketing/forms/newsletter/submit?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', origin: 'https://studio.example.org', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email: 'reader@example.org', token: 'form_token_1234567890123456' }).toString(),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    expect(response.headers.get('access-control-allow-origin')).toBe('https://studio.example.org');
    expect(await response.text()).toContain(`<p class="lede" role="alert">${publicMarketingMessagesEn.signupRateLimited}</p><div class="actions"><a class="button-link" href="/marketing/forms/newsletter?lang=en">${publicMarketingMessagesEn.signupBackToForm}</a></div>`);
    expect(lookupsBeforeLimiter).toBeGreaterThan(0);
    expect(lookupCount()).toBe(lookupsBeforeLimiter);
    expect(formLookupsBeforeLimiter).toBe(1);
    expect(formLookup).toHaveBeenCalledOnce();
    expect(formLookup).toHaveBeenCalledWith(acme.id, 'newsletter');
  });

  it('answers a throttled checkout with 429 and Retry-After', async () => {
    const app = buildApp(deps({ rateLimitBuckets: exhausted }));

    const response = await app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@together.dev' }),
    });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many requests' },
    });
  });

  it('answers a throttled sign-in method lookup with 429 and Retry-After', async () => {
    const app = buildApp(deps({ rateLimitBuckets: exhausted }));

    const response = await app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'buyer@together.dev' }),
    });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });

  it('spends dedicated lookup buckets so checkout keeps its own budget', async () => {
    const scopes: string[] = [];
    const app = buildApp(deps({
      rateLimitBuckets: {
        claim: async (input) => { scopes.push(input.scope); return true; },
        purgeExpired: async () => 0,
      },
    }));

    expect((await app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'buyer@together.dev' }),
    })).status).toBe(200);

    expect(scopes).toEqual(['sign-in:methods:ip', 'sign-in:methods:email', 'auth-resolve:ip', 'auth-resolve:tenant']);
  });

  it('claims the production lookup budget of 60 per address and 1000 per tenant', async () => {
    const claims: { scope: string; limit: number }[] = [];
    const app = buildApp({
      ...deps({
        rateLimitBuckets: {
          claim: async ({ scope, limit }) => { claims.push({ scope, limit }); return true; },
          purgeExpired: async () => 0,
        },
      }),
      publicRateLimitPolicies: selectPublicRateLimitPolicies({ NODE_ENV: 'production' }),
    });

    await app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'buyer@together.dev' }),
    });

    expect(claims).toEqual([
      { scope: 'sign-in:methods:ip', limit: 60 },
      { scope: 'sign-in:methods:email', limit: 10 },
      { scope: 'auth-resolve:ip', limit: 60 },
      { scope: 'auth-resolve:tenant', limit: 1_000 },
    ]);
  });

  it('keeps an exhausted lookup budget away from checkout and the other way round', async () => {
    const drained = (exhaustedScopes: readonly string[]): AppDeps['rateLimitBuckets'] => ({
      claim: async (input) => !exhaustedScopes.includes(input.scope),
      purgeExpired: async () => 0,
    });
    const lookup = (app: ReturnType<typeof buildApp>) => app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'buyer@together.dev' }),
    });
    const checkout = (app: ReturnType<typeof buildApp>) => app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@together.dev' }),
    });

    const lookupDrained = buildApp(deps({ rateLimitBuckets: drained(['auth-resolve:ip']) }));
    expect((await lookup(lookupDrained)).status).toBe(429);
    expect((await checkout(lookupDrained)).status).not.toBe(429);

    const writesDrained = buildApp(deps({ rateLimitBuckets: drained(['public-write:ip']) }));
    expect((await checkout(writesDrained)).status).toBe(429);
    expect((await lookup(writesDrained)).status).toBe(200);
  });

  it('answers a throttled magic-link request with 429 without sending a link', async () => {
    const configured = deps({ rateLimitBuckets: exhausted });
    const handler = vi.fn(async () => new Response(null, { status: 200 }));
    configured.auth = { ...configured.auth, handler };
    const app = buildApp(configured);

    const response = await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'buyer@together.dev' }),
    });

    expect(response.status).toBe(429);
    expect(handler).not.toHaveBeenCalled();
  });

  it('forwards an allowed magic-link request body to the auth handler', async () => {
    const keys: string[] = [];
    const configured = deps({
      rateLimitBuckets: {
        claim: async (input) => { keys.push(`${input.scope}:${input.key}`); return true; },
        purgeExpired: async () => 0,
      },
    });
    const handler = vi.fn(async (request: Request) => new Response(await request.text(), { status: 200 }));
    configured.auth = { ...configured.auth, handler };
    const app = buildApp(configured);

    const response = await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'localhost:48730', origin: 'http://localhost:48730', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ email: 'Buyer@Together.dev' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ email: 'Buyer@Together.dev' });
    expect(keys).toEqual([
      'sign-in:magic-link:ip:unattributed',
      'public-write:ip:unattributed',
      expect.stringMatching(/^auth-link:email:[a-f0-9]{64}$/u),
    ]);
  });

  it('refuses a passkey deletion on a removed custom domain at the origin check before the auth handler', async () => {
    const customDomain = tenantDomainFixture({
      id: 'domain-acme', tenantId: acme.id, domain: 'learn.acme.example', kind: 'custom', verified: true,
    });
    const deletePasskey = async (domains: TenantDomain[]) => {
      const configured = deps({ domains });
      const handler = vi.fn(async () => new Response(null, { status: 200 }));
      configured.auth = { ...configured.auth, handler };
      const response = await buildApp(configured).request(BETTER_AUTH_DELETE_PASSKEY_PATH, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', host: 'learn.acme.example', origin: 'https://learn.acme.example',
          cookie: 'better-auth.session_token=member-session',
        },
        body: JSON.stringify({ id: 'former-domain-passkey' }),
      });
      return { response, handler };
    };

    const served = await deletePasskey([customDomain]);
    expect(served.response.status).toBe(200);
    expect(served.handler).toHaveBeenCalledOnce();

    const removed = await deletePasskey([]);
    expect(removed.response.status).toBe(403);
    expect(await removed.response.json()).toMatchObject({
      ok: false, error: { code: 'forbidden', message: 'Request origin is not allowed' },
    });
    expect(removed.handler).not.toHaveBeenCalled();
  });

  it('leaves public reads and unthrottled writes alone', async () => {
    const scopes: string[] = [];
    const app = buildApp(deps({
      rateLimitBuckets: {
        claim: async (input) => { scopes.push(input.scope); return true; },
        purgeExpired: async () => 0,
      },
    }));

    expect((await app.request(API_PATHS.publicOffer, {
      headers: { [TENANT_HEADER]: 'acme' },
    })).status).toBe(200);
    expect(scopes).toEqual([]);

    expect((await app.request(API_PATHS.couponCheckoutValidation, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ productId: 'acme-published', couponCode: 'SAVE' }),
    })).status).not.toBe(429);
    expect(scopes).toEqual(['public-write:ip', 'public-write:tenant']);
  });

  it('answers HEAD on a parcel locker lookup with 404 without claiming a rate limit or asking the directory', async () => {
    const scopes: string[] = [];
    const configured = deps({
      rateLimitBuckets: {
        claim: async (input) => { scopes.push(input.scope); return true; },
        purgeExpired: async () => 0,
      },
    });
    configured.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: acme.name, billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
      { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true },
    ] });
    const directory = createPickupPointDirectoryFake();
    configured.pickupPoints = directory;
    const app = buildApp(configured);
    const path = API_PATHS.publicParcelLocker.replace(':code', TEST_PICKUP_POINTS.operating);

    const response = await app.request(path, { method: 'HEAD', headers: { [TENANT_HEADER]: 'acme' } });

    expect(response.status).toBe(404);
    expect(scopes).toEqual([]);
    expect(directory.lookups).toEqual([]);

    expect((await app.request(path, { headers: { [TENANT_HEADER]: 'acme' } })).status).toBe(200);
    expect(scopes).toContain('parcel-locker:ip');
    expect(directory.lookups).toEqual([TEST_PICKUP_POINTS.operating]);
  });
});

describe('public sign-up server failure', () => {
  const failingSignup = async (cause = 'Could not enqueue email: Failed query: insert into "email_outbox" ("id") values ($1)\nparams: reader@example.org') => {
    const errors: string[] = [];
    const configured = deps({ logger: { error: (message) => errors.push(message), warn: () => undefined } });
    const consentVersion = { id: 'newsletter-v1', tenantId: acme.id, definitionId: 'newsletter', version: 1, label: 'the monthly newsletter', documentVersionRef: { mode: 'url', url: 'https://studio.example.org/privacy' }, createdAt: '2026-07-01T00:00:00.000Z', createdBy: null } as const;
    const definitions = new InMemoryConsentDefinitionRepository();
    await definitions.create(acme.id, {
      id: 'newsletter', tenantId: acme.id, key: 'newsletter', kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
      documentRef: { mode: 'url', url: 'https://studio.example.org/privacy' }, status: 'active', createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z',
    }, consentVersion);
    configured.marketing = { ...marketingDeps(), definitions };
    const forms = new InMemoryMarketingSignupFormRepository();
    forms.forms.push({
      id: 'form-1', tenantId: acme.id, slug: 'newsletter', name: 'Newsletter', consentDefinitionId: 'newsletter', consentVersion,
      listId: null, tags: [], collectName: false, successText: { en: 'Thank you', pl: 'Thank you' },
      redirectUrl: null, allowedOrigins: [], token: 'form_token_1234567890123456', status: 'active', revision: 1,
      createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z',
    });
    configured.marketingSignup = {
      dispatchEmail: () => undefined,
      forms,
      transaction: { run: async () => err(internal(cause)) },
      clock: { nowIso: () => '2026-07-01T00:00:00.000Z' },
      ids: { nextId: () => 'id-1' },
      tokens: { nextToken: () => 'token-1' },
      hmac: { compute: () => 'hash' },
    };
    return { app: buildApp(configured), errors };
  };
  const loggedCause = `[signup] tenant=${acme.id} form=newsletter error=internal:Could not enqueue email: Failed query: insert into "email_outbox" ("id") values ($1)`;
  const submission = { email: 'reader@example.org', token: 'form_token_1234567890123456' };

  it('answers a JSON sign-up that fails on the server with the generic internal error and logs the cause with the workspace', async () => {
    const { app, errors } = await failingSignup();

    const response = await app.request('/api/public/marketing/forms/newsletter/submit?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/json' },
      body: JSON.stringify(submission),
    });

    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: { code: 'internal', message: 'Internal error' } });
    expect(text).not.toContain('email_outbox');
    expect(text).not.toContain('enqueue');
    expect(errors).toEqual([loggedCause]);
  });

  it('answers a form-page sign-up that fails on the server with the generic alert and logs the cause with the workspace', async () => {
    const { app, errors } = await failingSignup();

    const response = await app.request('/api/public/marketing/forms/newsletter/submit?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(submission).toString(),
    });

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    const html = await response.text();
    expect(html).toContain(`<p class="signup-alert" id="signup-error" role="alert" tabindex="-1">${publicMarketingMessagesEn.signupFailed}</p>`);
    expect(html).not.toContain('email_outbox');
    expect(html).not.toContain('enqueue');
    expect(errors).toEqual([loggedCause]);
  });

  it('logs a sign-up failure cause on one line without addresses or link parameters', async () => {
    const { app, errors } = await failingSignup('Could not enqueue email for reader@example.org\r\nfrom https://studio.example.org/join?ref=reader@example.org&token=abc#form\nparams: reader@example.org');

    const response = await app.request('/api/public/marketing/forms/newsletter/submit?lang=en', {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/json' },
      body: JSON.stringify(submission),
    });

    expect(response.status).toBe(500);
    expect(errors).toEqual([`[signup] tenant=${acme.id} form=newsletter error=internal:Could not enqueue email for [email] from https://studio.example.org/join`]);
  });
});

describe('email dispatch route', () => {
  it('requires the shared secret and returns the dispatch envelope', async () => {
    const app = buildApp(deps());
    expect((await app.request(API_PATHS.emailDispatch, { method: 'POST' })).status).toBe(401);
    const response = await app.request(API_PATHS.emailDispatch, {
      method: 'POST',
      headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { attemptsMade: 0, sentCount: 0, failedCount: 0 },
    });
  });

  it('drains the outbox for a scheduler GET carrying the cron bearer token', async () => {
    const dispatchEmails = vi.fn(async () => ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    const app = buildApp(deps({ dispatchEmails }));

    expect((await app.request(API_PATHS.emailDispatch)).status).toBe(401);
    expect((await app.request(API_PATHS.emailDispatch, {
      headers: { authorization: 'Bearer test-email-dispatch-secret' },
    })).status).toBe(401);
    expect(dispatchEmails).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.emailDispatch, {
      headers: { authorization: 'Bearer test-email-dispatch-cron-secret' },
    });

    expect(response.status).toBe(200);
    expect(dispatchEmails).toHaveBeenCalledOnce();
    expect(dispatchEmails).toHaveBeenCalledWith('cron');
  });

  it('releases expired stock reservations on the same tick before dispatching', async () => {
    const order: string[] = [];
    const base = deps({ dispatchEmails: async () => { order.push('dispatch'); return ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }); } });
    base.releaseExpiredStockReservations = async () => { order.push('sweep'); return ok({ released: 2 }); };
    const app = buildApp(base);
    const unauthorized = await app.request(API_PATHS.emailDispatch);
    expect(unauthorized.status).toBe(401);
    expect(order).toEqual([]);
    await app.request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    await app.request(API_PATHS.emailDispatch, { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } });
    expect(order).toEqual(['sweep', 'dispatch', 'sweep', 'dispatch']);
  });

  it('keeps dispatching e-mail when the expired reservation sweep fails', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const dispatchEmails = vi.fn(async () => ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    const base = deps({ dispatchEmails, logger });
    base.releaseExpiredStockReservations = async () => { throw new Error('database unavailable'); };
    const app = buildApp(base);
    const cron = await app.request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    const manual = await app.request(API_PATHS.emailDispatch, { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } });
    expect([cron.status, manual.status]).toEqual([200, 200]);
    expect(dispatchEmails.mock.calls).toEqual([['cron'], ['manual']]);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith('[stock] expired reservation sweep failed: database unavailable');
  });

  it('redelivers due free checkout fulfilments before refunds with a deadline 20 seconds after the tick started and keeps dispatching refunds when that fails', async () => {
    const calls: string[] = [];
    const logger = { error: vi.fn(), warn: vi.fn() };
    const dispatchFreeCheckoutFulfilments = vi.fn<AppDeps['dispatchFreeCheckoutFulfilments']>(async () => {
      calls.push('free-checkout');
      throw new Error('database unavailable');
    });
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>(async () => {
      calls.push('refunds');
      return ok({ processedCount: 0, outcomes: {} });
    });
    const app = buildApp(deps({ dispatchFreeCheckoutFulfilments, dispatchOrderRefundJobs, logger }));
    expect((await app.request(API_PATHS.emailDispatch)).status).toBe(401);
    expect(dispatchFreeCheckoutFulfilments).not.toHaveBeenCalled();
    const cron = await app.request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    const manual = await app.request(API_PATHS.emailDispatch, { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } });
    expect([cron.status, manual.status]).toEqual([200, 200]);
    const deadlineAt = Date.parse('1998-07-12T00:00:00.000Z') + 20_000;
    expect(dispatchFreeCheckoutFulfilments.mock.calls).toStrictEqual([[{ deadlineAt, maxJobs: 5 }], [{ deadlineAt }]]);
    expect(calls).toStrictEqual(['free-checkout', 'refunds', 'free-checkout', 'refunds']);
    expect(logger.error).toHaveBeenCalledWith('[free-checkout] tick dispatch failed: database unavailable');
  });

  it('dispatches due order refund jobs on the same tick with a deadline 45 seconds after the tick started and keeps dispatching e-mail when that fails', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const dispatchEmails = vi.fn(async () => ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>()
      .mockResolvedValueOnce(ok({ processedCount: 1, outcomes: { refunded: 1 } }))
      .mockRejectedValueOnce(new Error('database unavailable'));
    const app = buildApp(deps({ dispatchEmails, dispatchOrderRefundJobs, logger }));
    expect((await app.request(API_PATHS.emailDispatch)).status).toBe(401);
    expect(dispatchOrderRefundJobs).not.toHaveBeenCalled();
    const cron = await app.request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    const manual = await app.request(API_PATHS.emailDispatch, { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } });
    expect([cron.status, manual.status]).toEqual([200, 200]);
    const deadlineAt = Date.parse('1998-07-12T00:00:00.000Z') + 45_000;
    expect(dispatchOrderRefundJobs.mock.calls).toStrictEqual([[{ deadlineAt, maxJobs: 1, jobBudgetMs: 21_000 }], [{ deadlineAt }]]);
    expect(dispatchEmails.mock.calls).toEqual([['cron'], ['manual']]);
    expect(logger.error).toHaveBeenCalledWith('[order-refund] tick dispatch failed: database unavailable');
  });

  it.each([
    ['cron', { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } }],
    ['manual', { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } }],
  ] as const)('dispatches e-mail on the %s tick before order refunds, so a refund dispatch that hangs cannot hold e-mail back', async (trigger, init) => {
    const calls: string[] = [];
    let finishRefunds: () => void = () => undefined;
    const dispatchEmails = vi.fn<AppDeps['dispatchEmails']>(async (dispatchTrigger) => {
      calls.push(`email:${dispatchTrigger}`);
      return ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 });
    });
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>(() => {
      calls.push('refunds');
      return new Promise((resolve) => { finishRefunds = () => { resolve(ok({ processedCount: 0, outcomes: {} })); }; });
    });
    const app = buildApp(deps({ dispatchEmails, dispatchOrderRefundJobs }));
    const response = app.request(API_PATHS.emailDispatch, init);
    await vi.waitFor(() => { expect(dispatchOrderRefundJobs).toHaveBeenCalledOnce(); });
    expect(calls).toStrictEqual([`email:${trigger}`, 'refunds']);
    finishRefunds();
    expect((await response).status).toBe(200);
  });

  it.each([
    ['cron', { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } }],
    ['manual', { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } }],
  ] as const)('runs both staged object sweeps on the %s tick after e-mail and refunds, side by side, each with its own failure', async (_trigger, init) => {
    const calls: string[] = [];
    const logger = { error: vi.fn(), warn: vi.fn() };
    const dispatchEmails = vi.fn<AppDeps['dispatchEmails']>(async () => {
      calls.push('email');
      return ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 });
    });
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>(async () => {
      calls.push('refunds');
      return ok({ processedCount: 0, outcomes: {} });
    });
    const base = deps({ dispatchEmails, dispatchOrderRefundJobs, logger });
    let finishImages: () => void = () => undefined;
    const sweepQuarantinedImages = vi.fn<AppDeps['sweepQuarantinedImages']>(() => {
      calls.push('images');
      return new Promise((_resolve, reject) => { finishImages = () => { reject(new Error('image storage unavailable')); }; });
    });
    const sweepKeyDownloadFiles = vi.fn<AppDeps['sweepKeyDownloadFiles']>(async () => {
      calls.push('files');
      return err(integrationUnavailable('file storage unavailable'));
    });
    base.sweepQuarantinedImages = sweepQuarantinedImages;
    base.sweepKeyDownloadFiles = sweepKeyDownloadFiles;
    const response = buildApp(base).request(API_PATHS.emailDispatch, init);
    await vi.waitFor(() => { expect(sweepKeyDownloadFiles).toHaveBeenCalledOnce(); });
    expect(calls).toStrictEqual(['email', 'refunds', 'images', 'files']);
    finishImages();
    expect((await response).status).toBe(200);
    const deadlineAt = Date.parse('1998-07-12T00:00:00.000Z') + 50_000;
    expect(sweepQuarantinedImages.mock.calls).toStrictEqual([[{ deadlineAt }]]);
    expect(sweepKeyDownloadFiles.mock.calls).toStrictEqual([[{ deadlineAt }]]);
    expect(logger.error).toHaveBeenCalledWith('[change-proposal] quarantined image sweep failed: image storage unavailable');
    expect(logger.error).toHaveBeenCalledWith('[key-download] staged download file sweep failed: file storage unavailable');
  });

  it('logs a failed tick for a staged object sweep that answered with failed steps', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const base = deps({ logger });
    base.sweepQuarantinedImages = async () => ok({ tenants: 2, removed: 1, failed: 1 });
    base.sweepKeyDownloadFiles = async () => ok({ tenants: 3, removed: 0, failed: 2 });
    const response = await buildApp(base).request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    expect(response.status).toBe(200);
    expect(logger.error.mock.calls).toStrictEqual([
      ['[change-proposal] quarantined image sweep failed: 1 of its steps failed'],
      ['[key-download] staged download file sweep failed: 2 of its steps failed'],
    ]);
  });

  it.each([
    ['cron', { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } }],
    ['manual', { method: 'POST', headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' } }],
  ] as const)('starts neither staged object sweep on the %s tick once the dispatch before them used the time up to the sweep end', async (_trigger, init) => {
    let now = '1998-07-12T00:00:00.000Z';
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>(async () => {
      now = '1998-07-12T00:00:50.000Z';
      return ok({ processedCount: 0, outcomes: {} });
    });
    const base = deps({ dispatchOrderRefundJobs });
    base.clock = { nowIso: () => now };
    const sweepQuarantinedImages = vi.fn<AppDeps['sweepQuarantinedImages']>(async () => ok({ tenants: 0, removed: 0, failed: 0 }));
    const sweepKeyDownloadFiles = vi.fn<AppDeps['sweepKeyDownloadFiles']>(async () => ok({ tenants: 0, removed: 0, failed: 0 }));
    base.sweepQuarantinedImages = sweepQuarantinedImages;
    base.sweepKeyDownloadFiles = sweepKeyDownloadFiles;
    expect((await buildApp(base).request(API_PATHS.emailDispatch, init)).status).toBe(200);
    expect(dispatchOrderRefundJobs).toHaveBeenCalledOnce();
    expect(sweepQuarantinedImages).not.toHaveBeenCalled();
    expect(sweepKeyDownloadFiles).not.toHaveBeenCalled();
  });

  it('dispatches order refunds on the cron tick after e-mail and before Meta conversions', async () => {
    const calls: string[] = [];
    const dispatchEmails = vi.fn<AppDeps['dispatchEmails']>(async () => {
      calls.push('email');
      return ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 });
    });
    const dispatchOrderRefundJobs = vi.fn<AppDeps['dispatchOrderRefundJobs']>(async () => {
      calls.push('refunds');
      return ok({ processedCount: 0, outcomes: {} });
    });
    const base = deps({ dispatchEmails, dispatchOrderRefundJobs });
    base.metaCapi = {
      tenants: base.tenants, clock: base.clock, hash: base.contentHash,
      directory: { listAll: async () => [] },
      secrets: { resolve: async () => ok('test-token') }, gateway: { send: async () => ({ ok: true, fbtraceId: null }) },
      repository: { findOrder: async () => null, decide: async () => err(notFound()), listDueTenantIds: async () => { calls.push('meta-capi'); return []; },
        processNext: async () => false, listEvents: async () => [], listMemberConsents: async () => [] },
    };

    const response = await buildApp(base).request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });

    expect(response.status).toBe(200);
    expect(calls).toStrictEqual(['email', 'refunds', 'meta-capi']);
  });

  it('preserves the email result when the Meta tenant directory fails', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const result = { attemptsMade: 3, sentCount: 2, failedCount: 1 };
    const dispatchEmails = vi.fn(async () => ok(result));
    const base = deps({ dispatchEmails, logger });
    base.metaCapi = {
      tenants: base.tenants, clock: base.clock, hash: base.contentHash, logger,
      directory: { listAll: async () => { throw new Error('buyer@example.org secret-token'); } },
      secrets: { resolve: async () => ok('test-token') }, gateway: { send: async () => ({ ok: true, fbtraceId: null }) },
      repository: { findOrder: async () => null, decide: async () => err(notFound()), listDueTenantIds: async () => ['workspace'], processNext: async () => false,
        listEvents: async () => [], listMemberConsents: async () => [] },
    };
    const response = await buildApp(base).request(API_PATHS.emailDispatch, { headers: { authorization: 'Bearer test-email-dispatch-cron-secret' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: result });
    expect(dispatchEmails).toHaveBeenCalledWith('cron');
    expect(logger.warn.mock.calls).toEqual([['[meta-capi] cron dispatch_failed']]);
  });

  it('surfaces a dispatch failure as an error envelope', async () => {
    const app = buildApp(deps({ dispatchEmails: async () => err(internal('outbox unavailable')) }));
    const response = await app.request(API_PATHS.emailDispatch, {
      method: 'POST',
      headers: { 'x-email-dispatch-secret': 'test-email-dispatch-secret' },
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});

describe('automatic invoice dispatch route', () => {
  it('runs the durable dispatcher only for the configured cron bearer', async () => {
    const dispatchAutoInvoices = vi.fn(async () => ok({
      processed: true,
      processedCount: 1,
      orderId: 'order-1',
    }));
    const app = buildApp(deps({ dispatchAutoInvoices }));

    expect((await app.request(API_PATHS.autoInvoiceDispatch)).status).toBe(401);
    const response = await app.request(API_PATHS.autoInvoiceDispatch, {
      headers: { authorization: 'Bearer test-auto-invoice-dispatch-secret' },
    });

    expect(response.status).toBe(200);
    expect(dispatchAutoInvoices).toHaveBeenCalledOnce();
    expect(await response.json()).toEqual({
      ok: true,
      data: { processed: true, processedCount: 1, orderId: 'order-1' },
    });
  });
});

describe('smoke tenant reseed route', () => {
  const smokeTenantReseed = (run: SmokeTenantReseedPort['run']) => ({
    reseed: { run },
    platformAudit: { record: vi.fn<NonNullable<AppDeps['smokeTenantReseed']>['platformAudit']['record']>(async () => undefined) },
    environment: 'production',
    ids: { nextId: () => 'audit-1' },
    clock: { nowIso: () => '2026-09-05T12:00:00.000Z' },
  });

  it('rebuilds the smoke tenant only for the configured operator secret', async () => {
    const run = vi.fn<SmokeTenantReseedPort['run']>(async () => ({ tenantId: 'tenant-acme', wiped: [] }));
    const composed = smokeTenantReseed(run);
    const app = buildApp({ ...deps(), smokeTenantReseed: composed });

    const refused = await app.request(API_PATHS.smokeTenantReseed, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'wrong-secret' },
    });
    expect(refused.status).toBe(401);
    expect(run).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.smokeTenantReseed, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { tenantId: 'tenant-acme', environment: 'production', durationMs: 0, wiped: [], testPayments: 'not-configured' },
    });
    expect(composed.platformAudit.record).toHaveBeenCalledOnce();
  });

  it('answers a thrown test payments failure with a bare internal error and keeps its detail out of the audit', async () => {
    const leaks = [
      'params: ["9f2c4e1ab0d3"]',
      'https://checkout.stripe.com/c/pay/cs_test_a1B2c3D4e5',
      'https://acme.localhost/api/webhooks/stripe/tenant-acme?mode=test',
      'Stripe request req_7Hq2LmN9xY failed',
      `key_hash=${'5eab'.repeat(16)}`,
    ];
    const base = deps();
    const composed = {
      ...smokeTenantReseed(async () => ({ tenantId: 'tenant-acme', wiped: [] })),
      testPayments: {
        restrictedKey: 'rk_test_seam',
        configure: {
          ...base,
          payment: {
            ...base.payment,
            configureWebhook: async () => ok({ webhookEndpointId: 'we_seam', webhookSecret: 'whsec_seam' }),
            deleteWebhookEndpoint: async () => ok({ deleted: true as const }),
          },
          tenantSecrets: {
            ...base.tenantSecrets,
            upsertMany: async () => { throw new Error(`insert into tenant_secrets failed\n${leaks.join('\n')}`); },
          },
        },
      },
    };
    const app = buildApp({ ...base, smokeTenantReseed: composed });

    const response = await app.request(API_PATHS.smokeTenantReseed, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ ok: false, error: { code: 'internal', message: expect.any(String) } });
    const audits = JSON.stringify(composed.platformAudit.record.mock.calls);
    for (const leak of [...leaks, 'tenant_secrets', 'rk_test_seam', 'whsec_seam']) {
      expect(body).not.toContain(leak);
      expect(audits).not.toContain(leak);
    }
    expect(composed.platformAudit.record.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({ action: 'reseed-acme', status: 'succeeded', detail: 'test payments pending' }),
    ]);
  });

  it('reports a deployment that composed no reseed', async () => {
    const app = buildApp(deps());

    const response = await app.request(API_PATHS.smokeTenantReseed, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect(response.status).toBe(500);
  });
});

describe('staging secret sanitize route', () => {
  const undecryptable = {
    id: 'secret-foreign',
    tenantId: 't-acme',
    key: 'stripe.restrictedKey',
    ciphertext: 'foreign',
    iv: 'iv',
    authTag: 'tag',
    maskedPreview: 'rk_***',
    updatedAt: '2026-09-05T12:00:00.000Z',
  } as const;

  const sanitize = (
    over: Partial<AppDeps['sanitizeStagingSecrets']> = {},
  ): AppDeps['sanitizeStagingSecrets'] => ({
    ...deps().sanitizeStagingSecrets,
    secrets: {
      listAll: async () => [undecryptable],
      deleteById: vi.fn(async () => true),
    },
    secretCrypto: {
      encrypt: () => ({ ciphertext: 'cipher', iv: 'iv', authTag: 'tag' }),
      decrypt: () => err(internal('Stored secret failed integrity verification')),
    },
    removeCopiedSignInState: vi.fn(async () => undefined),
    ...over,
  });

  it('removes undecryptable secrets only for the configured operator secret', async () => {
    const composed = sanitize();
    const app = buildApp(deps({ sanitizeStagingSecrets: composed }));

    const refused = await app.request(API_PATHS.sanitizeStagingSecrets, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'wrong-secret' },
    });
    expect(refused.status).toBe(401);
    expect(composed.secrets.deleteById).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.sanitizeStagingSecrets, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        environment: 'staging',
        copiedSignInStateRemoved: false,
        scanned: 1,
        kept: 0,
        removed: [{ tenantId: 't-acme', key: 'stripe.restrictedKey' }],
        durationMs: 0,
      },
    });
    expect(composed.removeCopiedSignInState).not.toHaveBeenCalled();
  });

  it('removes copied sign-in state only on the explicit operator request', async () => {
    const composed = sanitize();
    const app = buildApp(deps({ sanitizeStagingSecrets: composed }));
    const call = (query: string) => app.request(`${API_PATHS.sanitizeStagingSecrets}${query}`, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect((await call('?copied-sign-in-state=keep')).status).toBe(400);
    expect((await call('?unexpected=remove')).status).toBe(400);
    expect(composed.removeCopiedSignInState).not.toHaveBeenCalled();
    const removed = await call('?copied-sign-in-state=remove');
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ ok: true, data: { copiedSignInStateRemoved: true } });
    expect(composed.removeCopiedSignInState).toHaveBeenCalledOnce();
  });

  it('refuses a production deployment', async () => {
    const composed = sanitize({ production: true });
    const app = buildApp(deps({ sanitizeStagingSecrets: composed }));

    const response = await app.request(API_PATHS.sanitizeStagingSecrets, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });

    expect(response.status).toBe(403);
    expect(composed.secrets.deleteById).not.toHaveBeenCalled();
  });
});

describe('tenant domain check route', () => {
  const summary = { checked: 2, verified: 1, failed: 0, alerted: 0, studioOverrides: { checked: 1, unreachable: 1 } };

  it('runs the scheduled check only for the configured operator secret', async () => {
    const checkTenantDomains = vi.fn(async () => ok(summary));
    const app = buildApp(deps({ checkTenantDomains }));

    const refused = await app.request(API_PATHS.tenantDomainDispatch, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'wrong-secret' },
    });
    expect(refused.status).toBe(401);
    expect(checkTenantDomains).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.tenantDomainDispatch, {
      method: 'POST',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-domain-check-secret' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: summary });
  });

  it('accepts the cron GET only with the same secret as a bearer token', async () => {
    const checkTenantDomains = vi.fn(async () => ok(summary));
    const app = buildApp(deps({ checkTenantDomains }));

    expect((await app.request(API_PATHS.tenantDomainDispatch)).status).toBe(401);
    expect((await app.request(API_PATHS.tenantDomainDispatch, {
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-domain-check-secret' },
    })).status).toBe(401);
    expect(checkTenantDomains).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.tenantDomainDispatch, {
      headers: { authorization: 'Bearer test-domain-check-secret' },
    });

    expect(response.status).toBe(200);
    expect(checkTenantDomains).toHaveBeenCalledOnce();
  });

  it('checks storage CORS for one verified custom domain through the tenant route', async () => {
    const storageConfiguration: StorageConfiguration = {
      provider: 'minio',
      endpoint: 'https://storage.example.test',
      region: 'us-east-1',
      bucket: 'tenant-assets',
      accessKeyId: 'access-key',
      secretAccessKey: 'secret-key',
    };
    const writes: Array<{ tenantId: string; entry: StorageCorsCacheEntry }> = [];
    let cachedCors: StorageCorsCacheEntry | null = null;
    const probeCors = vi.fn(async (_configuration: StorageConfiguration, origins: string[]) =>
      origins.map((origin) => ({ origin, status: 'blocked' as const })),
    );
    const app = scopedApp('owner', {
      overrides: {
        tenantDomains: tenantDomainRepositoryStub({
          listByTenant: async (tenantId) => [tenantDomainFixture({
            id: 'domain-1',
            tenantId,
            domain: 'courses.acme.example',
            verified: true,
          })],
        }),
        secretResolver: {
          resolve: async (_tenantId, key) =>
            key === 's3.configuration'
              ? ok(JSON.stringify(storageConfiguration))
              : err(notFound(`No secret "${key}"`)),
        },
        storage: {
          putObject: async () => ok(undefined),
          list: async () => ok({ objects: [], continuationToken: null }),
          getObject: async () => ok(new Uint8Array()),
          objectUrl: (configuration, key) => new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
          probe: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
          copyObject: () => Promise.reject(new Error('copyObject is not used here')),
          digestObject: () => Promise.reject(new Error('digestObject is not used here')),
          probeCors,
          presignPut: (input) => ok(input.url),
          presignGet: (input) => ok(input.url),
          delete: async () => ok({ deleted: true }),
          head: async () => ok({ sizeBytes: 1 }),
          healthcheck: async () => ok({ healthy: true }),
          test: async () => ok({ code: 'storage.available', message: 'Storage is available.' }),
        },
        storageCorsCache: {
          read: async () => cachedCors,
          write: async (tenantId, entry) => {
            cachedCors = entry;
            writes.push({ tenantId, entry });
          },
        },
      },
    });

    const response = await app.request(API_PATHS.tenantDomainStorageCorsCheck, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'acme.localhost:48730' },
      body: JSON.stringify({ domain: 'courses.acme.example' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        routing: {
          customDomains: [{ domain: 'courses.acme.example', storageCorsStatus: 'blocked' }],
        },
      },
    });
    expect(probeCors).toHaveBeenCalledExactlyOnceWith(storageConfiguration, ['https://courses.acme.example']);
    expect(writes).toEqual([{
      tenantId: acme.id,
      entry: {
        checkedAt: '1998-07-12T00:00:00.000Z',
        results: [{ origin: 'https://courses.acme.example', status: 'blocked' }],
      },
    }]);
  });
});

describe('health route', () => {
  it('keeps the compatibility endpoint and exposes deploy attestation', async () => {
    const up = await buildApp(deps()).request(API_PATHS.health);
    expect(await up.json()).toEqual({
      ok: true,
      data: {
        status: 'ok',
        database: 'up',
        version: '0.1.0-test',
        sha: 'test-sha',
        environment: 'preview',
        production: false,
        commit: 'test-sha',
        databaseFingerprint: 'b1bfbb98b4f7',
        expectedMigrations: 82,
        appliedMigrations: 82,
        schemaCurrent: true,
        schemaFingerprint: 'c087b16a6bb6',
        schemaFingerprintMatch: true,
        ksefValidator: 'ok',
        instance: { baseDomain: 'localhost', singleTenant: false, databaseIdentity: '0123456789abcdef' },
      },
    });

    const down = await buildApp(deps({ databaseUp: false })).request(API_PATHS.health);
    expect(await down.json()).toMatchObject({ ok: true, data: { database: 'down' } });
  });

  it('reports an unavailable KSeF validator without flipping health status', async () => {
    const response = await buildApp({ ...deps(), ksefValidatorHealth: async () => 'unavailable' }).request(API_PATHS.health);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { status: 'ok', ksefValidator: 'unavailable' } });
  });

  it('describes a single-tenant instance without a base domain', async () => {
    const response = await buildApp({ ...deps(), baseDomain: 'courses.acme.test', singleTenantMode: true }).request(API_PATHS.health);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      ok: true,
      data: { databaseFingerprint: 'b1bfbb98b4f7', instance: { baseDomain: null, singleTenant: true, databaseIdentity: '0123456789abcdef' } },
    });
    expect(envelopeSchema(healthOutputSchema).parse(body)).toMatchObject({ data: { instance: { singleTenant: true } } });
  });

  it('surfaces schema drift without flipping health status', async () => {
    const response = await buildApp(deps({
      schemaStatus: {
        expectedMigrations: 82,
        appliedMigrations: 80,
        schemaCurrent: false,
        schemaFingerprint: '4d5e6f708192',
        schemaFingerprintMatch: false,
      },
    })).request(API_PATHS.health);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        status: 'ok',
        database: 'up',
        schemaCurrent: false,
        expectedMigrations: 82,
        appliedMigrations: 80,
        schemaFingerprint: '4d5e6f708192',
        schemaFingerprintMatch: false,
      },
    });
  });

  it('names a migration journal the health attestation could not read', async () => {
    const response = await buildApp(deps({
      schemaStatus: {
        expectedMigrations: 82,
        appliedMigrations: null,
        migrationJournal: 'unreadable',
        schemaCurrent: false,
        schemaFingerprint: null,
        schemaFingerprintMatch: null,
      },
    })).request(API_PATHS.health);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { appliedMigrations: null, migrationJournal: 'unreadable', schemaCurrent: false },
    });
  });

  it('serves liveness without touching the database', async () => {
    let databasePings = 0;
    const configured = deps();
    configured.health = {
      pingDatabase: async () => {
        databasePings += 1;
        return false;
      },
      migrationCounts: async () => {
        databasePings += 1;
        return { expected: 82, applied: null, journal: 'missing' };
      },
      schemaStatus: async () => ({
        expectedMigrations: 82,
        appliedMigrations: 82,
        schemaCurrent: true,
        schemaFingerprint: 'c087b16a6bb6',
        schemaFingerprintMatch: true,
      }),
    };

    const response = await buildApp(configured).request(API_PATHS.healthLive);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { status: 'ok', version: '0.1.0-test', sha: 'test-sha' },
    });
    expect(databasePings).toBe(0);
  });

  it('returns unavailable from readiness when the database is down', async () => {
    const up = await buildApp(deps()).request(API_PATHS.healthReady);
    expect(up.status).toBe(200);
    expect(await up.json()).toMatchObject({
      ok: true,
      data: { status: 'ok', database: 'up', sha: 'test-sha' },
    });

    const down = await buildApp(deps({ databaseUp: false })).request(API_PATHS.healthReady);
    expect(down.status).toBe(503);
    expect(down.headers.get('cache-control')).toBe('no-store');
    expect(await down.json()).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'Database is not reachable' },
    });
  });

  it('stays unready until the database holds every migration this release ships', async () => {
    const pending = await buildApp(deps({ migrationCounts: { expected: 82, applied: 81, current: false } }))
      .request(API_PATHS.healthReady);
    expect(pending.status).toBe(503);
    expect(await pending.json()).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'Database migrations are behind this release: 81 of 82 applied' },
    });

    const untouched = await buildApp(deps({ migrationCounts: { expected: 82, applied: null, journal: 'missing' } }))
      .request(API_PATHS.healthReady);
    expect(untouched.status).toBe(503);
    expect(await untouched.json()).toEqual({
      ok: false,
      error: {
        code: 'unavailable',
        message: 'Database migrations are behind this release: no migration journal yet, 0 of 82 applied',
      },
    });

    const duplicated = await buildApp(deps({ migrationCounts: { expected: 82, applied: 82, current: false } }))
      .request(API_PATHS.healthReady);
    expect(duplicated.status).toBe(503);
    expect(await duplicated.json()).toEqual({
      ok: false,
      error: {
        code: 'unavailable',
        message: "Database migrations are behind this release: the journal holds 82 rows but not this release's newest migration",
      },
    });

    const ahead = await buildApp(deps({ migrationCounts: { expected: 82, applied: 83, current: true } }))
      .request(API_PATHS.healthReady);
    expect(ahead.status).toBe(200);
  });

  it('stays unready without blaming pending migrations when the journal cannot be read', async () => {
    const unreadable = await buildApp(deps({ migrationCounts: { expected: 82, applied: null, journal: 'unreadable' } }))
      .request(API_PATHS.healthReady);

    expect(unreadable.status).toBe(503);
    expect(unreadable.headers.get('cache-control')).toBe('no-store');
    expect(await unreadable.json()).toEqual({
      ok: false,
      error: {
        code: 'unavailable',
        message: "The migration journal could not be read, so this release's 82 migrations cannot be confirmed",
      },
    });
  });
});

describe('deep health route', () => {
  const deepHealthEnvelopeSchema = envelopeSchema(deepHealthOutputSchema);

  const countingDirectory = (configured: AppDeps): { calls: () => number } => {
    let calls = 0;
    const listAll = configured.tenantDirectory.listAll;
    configured.tenantDirectory = {
      listAll: async () => {
        calls += 1;
        return listAll();
      },
    };
    return { calls: () => calls };
  };

  it('answers 200 with a green report that discloses no tenant or subject counts', async () => {
    const response = await buildApp(deps()).request(API_PATHS.healthDeep);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        ok: true,
        checkedAt: expect.any(String),
        failing: [],
        warnings: [],
        storageCors: 'not-applicable',
        checks: [
          { name: 'tenant-directory', ok: true, ms: expect.any(Number), error: null, skipped: null },
          {
            name: 'scheduler-freshness',
            ok: true,
            ms: expect.any(Number),
            error: null,
            skipped: 'scheduler runs only on production',
          },
          { name: 'tenant-settings', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'public-offer', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'course-content', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'tenant-secret-decryption', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'email-transport', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'storage-presign', ok: true, ms: expect.any(Number), error: null, skipped: null },
          { name: 'storage-cors', ok: true, ms: expect.any(Number), error: null, skipped: null },
        ],
      },
    });
  });

  it('redacts secret key names on the anonymous endpoint', async () => {
    const configured = deps({ tenants: [acme] });
    configured.tenantSecrets.listByTenant = async () => [{
      id: 'secret-1', tenantId: acme.id, key: 'bunny.securityKey',
      ciphertext: 'private-ciphertext', iv: 'iv', authTag: 'tag', maskedPreview: 'masked',
      updatedAt: '2026-09-07T10:00:00.000Z',
    }];
    configured.secretCrypto.decrypt = () => err(internal('private failure detail'));

    const response = await buildApp(configured).request(API_PATHS.healthDeep);

    expect(response.status).toBe(500);
    const payload = deepHealthEnvelopeSchema.parse(await response.json());
    expect(payload).toMatchObject({ ok: true, data: {
      ok: false, failing: ['tenant-secret-decryption'],
      checks: expect.arrayContaining([expect.objectContaining({
        name: 'tenant-secret-decryption', ok: false, error: 'stored secret integrity check failed',
      })]),
    } });
    expect(JSON.stringify(payload)).not.toMatch(/bunny|private-ciphertext|private failure detail/);
  });

  it('serves the cached report for a minute and recomputes afterwards', async () => {
    const configured = deps();
    const directory = countingDirectory(configured);
    const app = buildApp(configured);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);

    try {
      await app.request(API_PATHS.healthDeep);
      await app.request(API_PATHS.healthDeep);
      expect(directory.calls()).toBe(1);

      clock.mockReturnValue(1_000_000 + DEEP_HEALTH_CACHE_TTL_MS - 1);
      await app.request(API_PATHS.healthDeep);
      expect(directory.calls()).toBe(1);

      clock.mockReturnValue(1_000_000 + DEEP_HEALTH_CACHE_TTL_MS);
      await app.request(API_PATHS.healthDeep);
      expect(directory.calls()).toBe(2);
    } finally {
      clock.mockRestore();
    }
  });

  it('answers 500 naming the failing checks without leaking the stored row', async () => {
    const configured = deps();
    configured.tenants = {
      ...configured.tenants,
      findSettings: async (tenantId) => {
        const settings = await deps().tenants.findSettings(tenantId);
        return settings === null ? null : { ...settings, billingPortalUrl: 'portal.acme.test' };
      },
    };

    const response = await buildApp(configured).request(API_PATHS.healthDeep);

    expect(response.status).toBe(500);
    const payload = deepHealthEnvelopeSchema.parse(await response.json());
    if (!payload.ok) throw new Error('the deep health route must answer with a report');
    expect(payload.data.ok).toBe(false);
    expect(payload.data.failing).toEqual(['tenant-settings']);
    expect(JSON.stringify(payload)).not.toContain('portal.acme.test');
  });

  it('answers with only aggregate storage CORS status when storage is configured', async () => {
    const configured = deps();
    configured.tenantDomains = tenantDomainRepositoryStub({
      listByTenant: async (tenantId) => tenantId === 't-acme'
        ? [tenantDomainFixture({
          id: 'domain-1',
          tenantId,
          domain: 'courses.example.org',
          verified: true,
        })]
        : [],
    });
    configured.secretResolver = {
      resolve: async (_tenantId, key) => key === 's3.configuration'
        ? ok(JSON.stringify({
          provider: 'minio',
          endpoint: 'https://storage.example.test',
          region: 'eu-central-1',
          bucket: 'creator-files',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        }))
        : err(notFound('not configured')),
    };
    configured.storage = {
      ...configured.storage,
      probeCors: async (_configuration, origins) => origins.map((origin) => ({
        origin,
        status: origin === 'https://courses.example.org' ? 'blocked' : 'ok',
      })),
    };

    const response = await buildApp(configured).request(API_PATHS.healthDeep);
    const payload = deepHealthEnvelopeSchema.parse(await response.json());
    if (!payload.ok) throw new Error('the deep health route must answer with a report');
    const serialized = JSON.stringify(payload.data);

    expect(response.status).toBe(200);
    expect(payload.data.storageCors).toBe('warning');
    expect(payload.data.warnings).toEqual(['storage-cors']);
    expect(serialized).not.toContain('courses.example.org');
    expect(serialized).not.toContain('acme.together.example');
    expect(serialized).not.toContain('tenantId');
    expect(serialized).not.toContain('results');
    expect(serialized).not.toContain('tenants');
    expect(serialized).not.toContain('subjects');
  });

  it('spends a dedicated per-address bucket and throttles with 429', async () => {
    const scopes: string[] = [];
    const counted = await buildApp(deps({
      rateLimitBuckets: {
        claim: async (input) => { scopes.push(input.scope); return true; },
        purgeExpired: async () => 0,
      },
    })).request(API_PATHS.healthDeep);
    expect(counted.status).toBe(200);
    expect(scopes).toEqual(['deep-health:ip']);

    const throttled = await buildApp(deps({
      rateLimitBuckets: { claim: async () => false, purgeExpired: async () => 0 },
    })).request(API_PATHS.healthDeep);

    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await throttled.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });
});

describe('API envelope totality', () => {
  it.each([
    ['unknown route', '/api/does-not-exist', 'GET', '/api/*'],
    ['wrong method', API_PATHS.health, 'POST', API_PATHS.health],
    [
      'wrong method token route',
      '/api/webhooks/ses/live-ses-webhook-token',
      'GET',
      '/api/webhooks/ses/:webhookToken',
    ],
  ])('returns a not_found envelope for an %s', async (_label, path, method, redactedPath) => {
    const response = await buildApp(deps({ authenticated: true })).request(path, { method });

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'not_found', message: `No API route for ${method} ${redactedPath}` },
    });
  });
});

describe('server edge security baseline', () => {
  it.each([
    null,
    'text/plain',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=test',
  ])('rejects owner secret mutations with %s content type', async (contentType) => {
    const base = deps();
    const upsert = vi.fn(base.tenantSecrets.upsert);
    const app = scopedApp('owner', {
      overrides: { tenantSecrets: { ...base.tenantSecrets, upsert } },
    });
    const response = await app.request(API_PATHS.tenantSecrets, {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        cookie: 'session=owner-session',
        origin: 'http://acme.localhost:48730',
        ...(contentType === null ? {} : { 'content-type': contentType }),
      },
      body: new TextEncoder().encode(JSON.stringify({ key: 'bunny.apiKey', value: 'replacement-secret' })),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false, error: { code: 'validation', message: 'Content-Type must be application/json' },
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['a JSON object', 'application/json', '{"metadata":{}}', 'Content-Type must be multipart/form-data'],
    ['an empty JSON body', 'application/json', '', 'Content-Type must be multipart/form-data'],
    ['a bare CSV', 'text/csv', 'email\nmember@example.test\n', 'Content-Type must be multipart/form-data'],
    ['bytes without a content type', null, new TextEncoder().encode('email'), 'Content-Type must be multipart/form-data'],
    ['an empty content type', '', new TextEncoder().encode('email'), 'Content-Type must be multipart/form-data'],
    ['no body and no content type', null, null, 'Content-Type must be multipart/form-data'],
    ['multipart/mixed', 'multipart/mixed; boundary=part', '--part--\r\n', 'Content-Type must be multipart/form-data'],
    ['a multipart form without a boundary', 'multipart/form-data', '--part--\r\n', 'Malformed multipart form'],
    ['a multipart form cut off before its end', 'multipart/form-data; boundary=part', '--part\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n{}', 'Malformed multipart form'],
    ['an empty multipart form', 'multipart/form-data; boundary=part', '', 'Malformed multipart form'],
  ])('refuses a contact import upload of %s as invalid once the caller is signed in', async (_name, contentType, body, message) => {
    const upload = (app: ReturnType<typeof buildApp>) => app.request(API_PATHS.marketingContactImportUpload, {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        cookie: 'session=upload-session',
        origin: 'http://acme.localhost:48730',
        ...(contentType === null ? {} : { 'content-type': contentType }),
      },
      body,
    });

    expect((await upload(buildApp(deps({ getAuthenticatedUser: async () => null })))).status).toBe(401);
    for (const scope of ['owner', 'staff', 'member'] as const) {
      const response = await upload(scopedApp(scope));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message } });
    }
  });

  it.each(['application/json', 'application/json; charset=utf-8'])(
    'permits owner secret mutations with %s', async (contentType) => {
      const base = deps();
      const upsert = vi.fn(base.tenantSecrets.upsert);
      const app = scopedApp('owner', {
        overrides: { tenantSecrets: { ...base.tenantSecrets, upsert } },
      });
      const response = await app.request(API_PATHS.tenantSecrets, {
        method: 'POST',
        headers: { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': contentType, cookie: 'session=owner-session' },
        body: JSON.stringify({ key: 'bunny.apiKey', value: 'replacement-secret' }),
      });

      expect(response.status).toBe(200);
      expect(upsert).toHaveBeenCalledOnce();
    },
  );

  it('sets secure headers and keeps authenticated responses out of shared caches', async () => {
    const response = await deps({ authenticated: true });
    const app = buildApp(response);
    const result = await app.request(API_PATHS.health);

    expect(result.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(result.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(result.headers.get('content-security-policy')).toContain("connect-src 'self' https://*.sentry.io");
    expect(result.headers.get('content-security-policy')).not.toContain("connect-src 'self' https:;");
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(result.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(result.headers.get('cache-control')).toBe('no-store');
  });

  it('allows tenant bucket connections for SPA entries without widening server-rendered documents', async () => {
    const app = buildApp(deps());
    const panel = await app.request('/panel/lessons/lesson-1');
    const checkout = await app.request('/checkout/product-1');
    const unsubscribe = await app.request('/u/unsubscribe_token_123456789012345');
    const confirmation = await app.request('/marketing/confirm/confirmation_token_123456789012345');
    const legal = await app.request('/legal/terms');

    for (const response of [panel, checkout, unsubscribe, confirmation, legal]) {
      expect(response.headers.get('content-security-policy')).toContain("form-action 'self'");
    }
    expect(panel.headers.get('content-security-policy')).toContain("connect-src 'self' https:;");
    expect(checkout.headers.get('content-security-policy')).toContain("connect-src 'self' https:;");
    for (const response of [unsubscribe, confirmation, legal]) {
      expect(response.headers.get('content-security-policy')).toContain("connect-src 'self' https://*.sentry.io");
      expect(response.headers.get('content-security-policy')).not.toContain("connect-src 'self' https:;");
    }
  });

  it.each([
    ['neither vendor', null, null],
    ['GA4', 'G-ABCDEF', null],
    ['Meta', null, '12345678'],
    ['both vendors', 'G-ABCDEF', '12345678'],
  ])('allows both vendor script sources on success documents with %s configured', async (_label, analyticsTagId, analyticsMetaPixelId) => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, analyticsTagId, analyticsMetaPixelId });
    h.app.get('/offer/:slug', (c) => c.html('<main>Checkout</main>'));
    h.app.get('/checkout/:reference', (c) => c.html('<main>Checkout</main>'));
    for (const path of ['/checkout/product-1?status=success', '/offer/bundle?status=success', '/offer/bundle?checkout=together&status=success']) {
      const response = await h.app.request(path, { headers: { host: 'acme.localhost' } });
      expect(response.status).toBe(200);
      const directives = parseCsp(response);
      expect(directives.get('script-src')).toEqual(new Set([
        "'self'", scriptNonce(directives),
        'https://www.googletagmanager.com/gtag/', 'https://connect.facebook.net',
      ]));
      expect(directives.get('connect-src')).toEqual(new Set(["'self'", 'https:']));
      expect(directives.get('img-src')).toEqual(new Set(["'self'", 'data:', 'https:']));
    }
  });

  it.each([undefined, false, true])('gates only the Stripe sources on inline flag %s while preserving the parcel locker map policy', async (stripeElementsEnabled) => {
    const h = await directSalesLinkApp();
    if (stripeElementsEnabled === undefined) delete h.base.stripeElementsEnabled;
    else h.base.stripeElementsEnabled = stripeElementsEnabled;
    h.base.tenants.findSettings = async () => ({ ...h.settings, analyticsTagId: 'G-ABCDEF', analyticsMetaPixelId: '12345678',
      termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy' });
    h.app.get('/offer/:slug', (c) => c.html('<main>Checkout</main>'));
    h.app.get('/checkout/:reference', (c) => c.html('<main>Checkout</main>'));
    for (const shellPath of ['/', '/login', '/register', '/my', '/my/products', '/panel', '/panel/settings', '/panel/orders']) {
      h.app.get(shellPath, (c) => c.html('<main>Application shell</main>'));
    }
    const htmlDocument = async (path: string) => {
      const response = await h.app.request(path, { headers: { host: 'acme.localhost' } });
      expect(response.status, path).toBe(200);
      expect(response.headers.get('content-type'), path).toMatch(/^text\/html/u);
      return parseCsp(response);
    };
    h.app.get('/checkout/cart/pay', (c) => c.html('<main>Cart</main>'));
    for (const path of ['/checkout/product-1', '/checkout/product-1?status=cancelled', '/checkout/cart', '/checkout/cart/pay', '/checkout/cart/pay?status=cancelled', '/offer/bundle?checkout=together', '/offer/bundle?status=cancelled', '/offer/bundle?checkout=together&status=cancelled']) {
      const directives = await htmlDocument(path);
      expect(directives.get('script-src'), path).toEqual(new Set([
        "'self'", scriptNonce(directives), 'https://geowidget.inpost.pl',
        ...(stripeElementsEnabled ? ['https://js.stripe.com', 'https://*.js.stripe.com'] : []),
      ]));
      expect(directives.get('style-src'), path).toEqual(new Set(["'self'", "'unsafe-inline'", 'https://geowidget.inpost.pl']));
      expect(directives.get('font-src'), path).toEqual(new Set(["'self'", 'data:']));
      expect(directives.has('worker-src'), path).toBe(false);
      expect(directives.get('connect-src'), path).toEqual(new Set(path.startsWith('/offer/')
        ? ["'self'", 'https://*.sentry.io', ...(stripeElementsEnabled ? ['https://api.stripe.com'] : [])]
        : ["'self'", 'https:', ...(stripeElementsEnabled ? ['https://api.stripe.com'] : [])]));
      expect(directives.get('frame-src'), path).toEqual(new Set([
        'https:', ...(stripeElementsEnabled ? ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com'] : []),
      ]));
    }
    for (const path of [
      '/checkout/product-1?status=success', '/checkout/product-1?status=success&session_id=cs_live_one',
      '/checkout/product-1?checkout=together&status=success', '/offer/bundle?status=success', '/offer/bundle?checkout=together&status=success',
    ]) {
      const directives = await htmlDocument(path);
      expect(directives.get('script-src'), path).toEqual(new Set([
        "'self'", scriptNonce(directives), 'https://www.googletagmanager.com/gtag/', 'https://connect.facebook.net',
      ]));
      expect(directives.get('style-src'), path).toEqual(new Set(["'self'", "'unsafe-inline'"]));
      expect(directives.get('connect-src'), path).toEqual(new Set(["'self'", 'https:']));
      expect(directives.get('frame-src'), path).toEqual(new Set(['https:']));
      expect(directives.has('worker-src'), path).toBe(false);
    }
    for (const path of [
      '/', '/login', '/login?status=cancelled', '/register', '/my', '/my?checkout=together', '/my/products', '/my/products?status=cancelled',
      '/panel', '/panel/settings', '/panel/orders?status=cancelled', '/panel/orders?checkout=together', '/offer/bundle',
    ]) {
      const directives = await htmlDocument(path);
      expect(directives.get('script-src'), path).toEqual(new Set(["'self'", scriptNonce(directives)]));
      expect(directives.get('style-src'), path).toEqual(new Set(["'self'", "'unsafe-inline'"]));
      expect(directives.get('frame-src'), path).toEqual(new Set(['https:']));
      expect(['script-src', 'connect-src', 'frame-src'].flatMap((name) => [...directives.get(name) ?? []])
        .filter((source) => stripeCspOrigins.includes(source)), path).toEqual([]);
      expect(directives.has('worker-src'), path).toBe(false);
    }
    const legal = await h.app.request('/legal/terms', { headers: { host: 'acme.localhost' } });
    expect(legal.headers.get('content-security-policy')).not.toContain('geowidget.inpost.pl');
    expect(legal.headers.get('content-security-policy')).not.toContain('furgonetka.pl');
    expect((legal.headers.get('content-security-policy') ?? '').split(/[;\s]+/).filter((source) => stripeCspOrigins.includes(source))).toEqual([]);
  });

  it('gives the hosted cart documents and a "cart" product reference exactly the policy of the single-product checkout documents', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, analyticsTagId: 'G-ABCDEF', analyticsMetaPixelId: '12345678',
      termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy' });
    h.app.get('/checkout/:reference', (c) => c.html('<main>Checkout</main>'));
    h.app.get('/checkout/cart/pay', (c) => c.html('<main>Cart</main>'));
    const policy = async (path: string) => {
      const response = await h.app.request(path, { headers: { host: 'acme.localhost' } });
      expect(response.status, path).toBe(200);
      expect(response.headers.get('content-type'), path).toMatch(/^text\/html/u);
      const directives = parseCsp(response);
      const nonce = scriptNonce(directives);
      directives.get('script-src')?.delete(nonce);
      return directives;
    };
    const lines = 'lines=00000000-0000-4000-8000-0000000000a1.2~00000000-0000-4000-8000-0000000000a2.1';
    const form = new Set(["'self'", 'https://geowidget.inpost.pl']);
    const success = new Set(["'self'", 'https://www.googletagmanager.com/gtag/', 'https://connect.facebook.net']);
    for (const [query, scriptSources] of [
      ['', form], ['status=cancelled', form], ['code=SPRING', form], ['checkout=together', form], ['status=successful', form],
      ['status=success', success], ['status=success&purchase_kind=one_time&session_id=cs_live_one', success],
    ] as const) {
      const cart = await policy(`/checkout/cart/pay?${lines}${query === '' ? '' : `&${query}`}`);
      expect(cart, query).toEqual(await policy(`/checkout/product-1${query === '' ? '' : `?${query}`}`));
      expect(await policy(`/checkout/cart${query === '' ? '' : `?${query}`}`), query).toEqual(cart);
      expect(cart.get('script-src'), query).toEqual(scriptSources);
      expect(cart.get('style-src'), query).toEqual(new Set(["'self'", "'unsafe-inline'", ...(scriptSources === form ? ['https://geowidget.inpost.pl'] : [])]));
      expect(cart.has('worker-src'), query).toBe(false);
      expect(cart.get('connect-src'), query).toEqual(new Set(["'self'", 'https:']));
    }
    expect(await policy('/checkout/cart/pay')).toEqual(await policy('/checkout/product-1'));
    expect(await policy('/checkout/cart')).toEqual(await policy('/checkout/product-1'));
  });

  it('keeps baseline CSP outside checkout success documents', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, analyticsTagId: 'G-ABCDEF', analyticsMetaPixelId: '12345678',
      termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy' });
    h.app.get('/offer/:slug', (c) => c.html('<main>Checkout</main>'));
    h.app.get('/checkout/:reference', (c) => c.html('<main>Checkout</main>'));
    for (const path of [
      '/checkout/product-1', '/checkout/product-1?status=cancelled',
      '/checkout/product-1?status=successful', '/checkout/product-1?checkout=together',
      '/offer/bundle?status=cancelled', '/offer/bundle?checkout=together',
      '/offer/bundle?status=successful', '/offer/bundle',
      '/panel/settings?status=success', '/my/products?status=success',
      '/legal/terms', API_PATHS.publicPaymentConfig,
    ]) {
      const response = await h.app.request(path, { headers: { host: 'acme.localhost' } });
      const directives = parseCsp(response);
      const formDocument = path.startsWith('/checkout/') || path.includes('checkout=together') || path.includes('status=cancelled');
      expect(directives.get('script-src')).toEqual(new Set([
        "'self'", scriptNonce(directives),
        ...(formDocument ? ['https://geowidget.inpost.pl'] : []),
      ]));
      const serverDocument = path.startsWith('/offer/') || path.startsWith('/legal/') || path.startsWith('/api/');
      expect(directives.get('connect-src')).toEqual(new Set([
        "'self'", serverDocument ? 'https://*.sentry.io' : 'https:',
      ]));
      expect(directives.get('img-src')).toEqual(new Set(["'self'", 'data:', 'https:']));
    }
  });

  it('rejects API request bodies over 100KB with a taxonomy envelope', async () => {
    const app = buildApp(deps());
    const response = await app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: {
        'content-length': String(100 * 1024 + 1),
        host: 'acme.localhost',
      },
      body: '{}',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });

  it('caps public form posts outside the API prefix', async () => {
    const response = await buildApp(deps()).request('/u/token/preferences', {
      method: 'POST',
      headers: {
        'content-length': String(16 * 1024 + 1),
        host: 'acme.localhost',
      },
      body: 'definitionIds=product-news',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: {
        code: 'validation',
        message: `Request body exceeds the ${16 * 1024} byte limit`,
      },
    });
  });

  it('allows content authoring requests above 100KB to reach authentication', async () => {
    const body = JSON.stringify({ bodyHtml: 'x'.repeat(100 * 1024) });
    const response = await buildApp(deps({ authenticated: true })).request(API_PATHS.marketingLayouts, {
      method: 'POST',
      headers: {
        'content-length': String(Buffer.byteLength(body)),
        host: 'acme.localhost',
      },
      body,
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
  });

  it('does not open CORS on an authenticated route', async () => {
    const app = buildApp(deps({ authenticated: true }));
    const response = await app.request(API_PATHS.me, {
      headers: { origin: 'https://example.test' },
    });

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('returns a visitor identity on a foreign host while keeping actions protected', async () => {
    const app = scopedApp('none');
    const headers = { host: 'acme.localhost:48730' };
    const response = await app.request(API_PATHS.me, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true, data: { email: 'user@acme.test', tenantAccess: 'none', tenant: null },
    });
    expect((await app.request(API_PATHS.members, { headers })).status).toBe(403);
  });

  it.each([API_PATHS.publicOffer, API_PATHS.publicNavigation, API_PATHS.authConfig])(
    'serves %s identically to signed-in non-members and anonymous visitors', async (path) => {
      const anonymous = scopedApp('none', {
        overrides: { authPort: { ...deps().authPort, getAuthenticatedUser: async () => null } },
      });
      const headers = { host: 'acme.localhost:48730' };
      const visitor = await scopedApp('none').request(path, { headers });
      const expected = await anonymous.request(path, { headers });
      expect(visitor.status).toBe(200);
      expect(await visitor.json()).toEqual(await expected.json());
    },
  );

  it('projects account security fields through GET /api/me', async () => {
    const read = vi.fn(async () => ({ hasPassword: true, twoFactorEnabled: true }));
    const app = scopedApp('member', { overrides: { accountSecurity: { read } } });
    const response = await app.request(API_PATHS.me, { headers: { host: 'acme.localhost:48730' } });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { userId: 'user-1', hasPassword: true, twoFactorEnabled: true },
    });
    expect(read).toHaveBeenCalledExactlyOnceWith('user-1');
  });
});

describe('lesson attachment download route', () => {
  const lesson: CourseLesson = {
    id: 'lesson-download',
    tenantId: acme.id,
    name: 'Download lesson',
    isPreview: false,
    contents: [],
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };
  const attachment: LessonAttachment = {
    id: 'attachment-download',
    tenantId: acme.id,
    lessonId: lesson.id,
    fileName: 'private.pdf',
    contentType: 'application/pdf',
    sizeBytes: 4096,
    storageKey: 'lesson-attachments/private.pdf',
    status: 'ready',
    createdAt: '1998-07-12T00:00:00.000Z',
  };
  const app = scopedApp('owner', {
    overrides: {
      lessons: {
        list: async () => [lesson],
        listPreviews: async () => [],
        listOutlines: async () => [lesson],
        findById: async (tenantId, lessonId) =>
          tenantId === acme.id && lessonId === lesson.id ? lesson : null,
        findByIds: async () => [lesson],
        existingIds: async () => [lesson.id],
        create: async () => undefined,
        delete: async () => false,
      },
      attachments: {
        create: async () => undefined,
        findById: async (tenantId, attachmentId) =>
          tenantId === acme.id && attachmentId === attachment.id ? attachment : null,
        listByLesson: async () => [attachment],
        listReadyByLesson: async () => [attachment],
        markReady: async () => attachment,
        delete: async () => false,
      },
      secretResolver: {
        resolve: async () => ok(JSON.stringify({
          provider: 'minio',
          endpoint: 'https://storage.example.test',
          region: 'eu-central-1',
          bucket: 'creator-files',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        })),
      },
      storage: {
        putObject: async () => ok(undefined),
        list: async () => ok({ objects: [], continuationToken: null }),
        getObject: async () => ok(new Uint8Array()),
        objectUrl: (configuration, key) =>
          new URL(`${configuration.endpoint}/${configuration.bucket}/${key}`),
        probe: async () => ok({ code: 'storage.available', message: 'ok' }),
        copyObject: () => Promise.reject(new Error('copyObject is not used here')),
        digestObject: () => Promise.reject(new Error('digestObject is not used here')),
        probeCors: async (_configuration, origins) => origins.map((origin) => ({ origin, status: 'ok' })),
        presignPut: (input) => ok(input.url),
        presignGet: () => ok('https://download.example.test/signed'),
        delete: async () => ok({ deleted: true }),
        head: async () => ok({ sizeBytes: attachment.sizeBytes }),
        healthcheck: async () => ok({ healthy: true }),
        test: async () => ok({ code: 'storage.available', message: 'ok' }),
      },
    },
  });
  const path = API_PATHS.studentLessonAttachmentDownload
    .replace(':lessonId', lesson.id)
    .replace(':attachmentId', attachment.id);

  it('redirects an authorized request to the signed object URL', async () => {
    const response = await app.request(path, { headers: { host: 'acme.localhost:48730' } });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://download.example.test/signed');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns an API envelope when the use-case rejects the attachment', async () => {
    const response = await app.request(path.replace(attachment.id, 'missing'), {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('attachments of a free preview lesson in a public course', () => {
  const course: Course = {
    id: 'course-open', tenantId: acme.id, name: 'Open course', description: '', imageUrl: null, salesUrl: null, moduleOrder: ['module-open'],
    publiclyVisible: true, archivedAt: null, legacyId: null, createdAt: '1998-07-12T00:00:00.000Z',
  };
  const lesson: CourseLesson = {
    id: 'lesson-open', tenantId: acme.id, name: 'Open lesson', isPreview: true, contents: [], legacyId: null, createdAt: '1998-07-12T00:00:00.000Z',
  };
  const placing: CourseModule = {
    id: 'module-open', tenantId: acme.id, courseIds: [course.id], title: 'Open module', prefix: null, name: 'Open module', legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z', chapters: [{ id: 'chapter-open', name: 'Chapter', contents: [{ id: 'entry-open', name: lesson.name, lessonId: lesson.id }] }],
  };
  const attachment: LessonAttachment = {
    id: 'attachment-open', tenantId: acme.id, lessonId: lesson.id, fileName: 'worksheet.pdf', contentType: 'application/pdf', sizeBytes: 2048,
    storageKey: 'lesson-attachments/worksheet.pdf', status: 'ready', createdAt: '1998-07-12T00:00:00.000Z',
  };
  const presignGet = vi.fn(() => ok('https://download.example.test/signed'));
  const visitorApp = () => {
    const base = deps();
    return scopedApp('none', {
      overrides: {
        authPort: { ...base.authPort, getAuthenticatedUser: async () => null },
        courses: { ...base.courses, list: async () => [course], findById: async (tenantId, id) => (tenantId === acme.id && id === course.id ? course : null) },
        modules: { ...base.modules, list: async () => [placing] },
        lessons: { ...base.lessons, findById: async (tenantId, id) => (tenantId === acme.id && id === lesson.id ? lesson : null) },
        attachments: {
          ...base.attachments,
          findById: async (tenantId, id) => (tenantId === acme.id && id === attachment.id ? attachment : null),
          listReadyByLesson: async () => [attachment],
        },
        storage: { ...base.storage, presignGet },
      },
    });
  };
  const headers = { host: 'acme.localhost:48730' };

  it('refuses the attachment list and a download to an anonymous visitor, signing no object address', async () => {
    const app = visitorApp();
    const list = await app.request(API_PATHS.studentLessonAttachments.replace(':lessonId', lesson.id), { headers });
    const download = await app.request(API_PATHS.studentLessonAttachmentDownload.replace(':lessonId', lesson.id).replace(':attachmentId', attachment.id), { headers });

    expect({ list: list.status, download: download.status }).toEqual({ list: 401, download: 401 });
    expect(presignGet).not.toHaveBeenCalled();
  });
});

describe('student lesson playback route', () => {
  it.each([API_PATHS.studentLesson, API_PATHS.studentLessonPlayback])(
    'serves %s and records telemetry when a stored video secret fails integrity verification',
    async (path) => {
      const failure = internal('Stored secret failed integrity verification');
      const recordAppError = vi.fn();
      const lesson: CourseLesson = {
        id: 'lesson-secret-invalid', tenantId: acme.id, name: 'Video lesson', isPreview: false,
        contents: [
          { type: 'html', html: '<p>Lesson notes</p>' },
          { type: 'video', storageKey: 'videos/one', streamLibraryId: 'library-1', streamVideoId: 'video-1' },
        ],
        legacyId: null, createdAt: '1998-08-07T00:00:00.000Z',
      };
      const base = deps();
      const resolve = vi.fn(async () => err(failure));
      const app = scopedApp('owner', {
        overrides: {
          lessons: { ...base.lessons, findById: async () => lesson },
          tenants: {
            ...base.tenants,
            findSettings: async (tenantId) => {
              const settings = await base.tenants.findSettings(tenantId);
              return settings === null ? null : { ...settings, bunnyStreamLibraryId: 'library-1' };
            },
          },
          secretResolver: { resolve },
          telemetry: { recordAppError },
        },
      });

      const response = await app.request(path.replace(':lessonId', lesson.id), {
        headers: { host: 'acme.localhost:48730' },
      });

      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      if (path === API_PATHS.studentLesson) {
        const payload = envelopeSchema(studentLessonOutputSchema).parse(body);
        expect(payload).toMatchObject({ ok: true, data: { lesson, authenticated: true } });
        if (!payload.ok) throw new Error('Expected a successful lesson envelope');
        expect(payload.data.lesson.contents).toEqual(lesson.contents);
      } else {
        expect(body).toMatchObject({
          ok: true,
          data: { videos: [{ kind: 'unavailable', storageKey: 'videos/one', reason: 'secret_invalid' }] },
        });
      }
      expect(resolve).toHaveBeenCalledExactlyOnceWith(acme.id, 'bunny.securityKey');
      expect(recordAppError).toHaveBeenCalledExactlyOnceWith(failure);
    },
  );

  it('returns contract-checked signed playback URLs without caching', async () => {
    const playbackLesson: CourseLesson = {
      id: 'lesson-playback',
      tenantId: acme.id,
      name: 'Playback lesson',
      isPreview: false,
      contents: [{
        type: 'video',
        storageKey: 'videos/playback',
        streamLibraryId: 'library-1',
        streamVideoId: 'video-1',
      }],
      legacyId: null,
      createdAt: '1998-08-07T00:00:00.000Z',
    };
    const base = deps();
    const app = scopedApp('owner', {
      overrides: {
        lessons: {
          ...base.lessons,
          findById: async () => playbackLesson,
        },
        tenants: {
          ...base.tenants,
          findSettings: async () => ({
            name: acme.name,
            socialLinks: [],
            signInNotice: { enabled: false, text: '' },
            billingPortalUrl: null,
            bunnyStreamLibraryId: 'library-1',
            bunnyStreamCdnHostname: 'vz-demo.b-cdn.net',
            logoUrl: null,
            logoDarkUrl: null,
            accentColor: null,
            accentLight: null,
            faviconUrl: null,
            ogTitle: null,
            ogDescription: null,
            ogImageUrl: null,
            supportEmail: null,
            supportUrl: null,
            termsUrl: null,
            privacyUrl: null,
            defaultHomeSpaceId: null,
          }),
        },
        secretResolver: { resolve: async () => ok('security-key') },
      },
    });
    const response = await app.request(
      API_PATHS.studentLessonPlayback.replace(':lessonId', playbackLesson.id),
      { headers: { host: 'acme.localhost:48730' } },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        lessonId: playbackLesson.id,
        videos: [{
          kind: 'bunny',
          storageKey: 'videos/playback',
          videoId: 'video-1',
          libraryId: 'library-1',
          hlsUrl: expect.stringContaining('https://vz-demo.b-cdn.net/video-1/playlist.m3u8'),
          signed: true,
        }],
      },
    });
  });
});

describe('purchased product download route', () => {
  const downloadProduct: Product = {
    ...product({ id: 'digital-download', tenantId: acme.id, title: 'Creator workbook', published: true }),
    type: 'digital_download',
  };
  const asset: ProductDownloadAsset = {
    id: 'download-asset',
    lineageId: 'download-asset',
    versionNumber: 1,
    versionNote: null,
    supersededAt: null,
    replacesAssetId: null,
    tenantId: acme.id,
    productId: downloadProduct.id,
    fileName: 'workbook.pdf',
    contentType: 'application/pdf',
    sizeBytes: 4096,
    storageKey: 'product-downloads/digital-download/download-asset/workbook.pdf',
    status: 'ready',
    createdAt: '1998-07-12T00:00:00.000Z',
  };
  const grant: ProductGrant = {
    mode: 'live',
    id: 'download-grant',
    tenantId: acme.id,
    memberId: 'member-1',
    productId: downloadProduct.id,
    source: 'stripe',
    startsAt: '1998-07-01T00:00:00.000Z',
    expiresAt: null,
    legacyId: null,
    createdAt: '1998-07-01T00:00:00.000Z',
  };
  const path = API_PATHS.memberProductDownload
    .replace(':productId', downloadProduct.id)
    .replace(':assetId', asset.id);
  const overrides = (entitled: boolean): Partial<AppDeps> => ({
    grants: {
      ...deps().grants,
      listActiveForMember: async () => entitled ? [grant] : [],
    },
    downloadAssets: {
      ...deps().downloadAssets,
      findById: async () => asset,
    },
    secretResolver: {
      resolve: async () => ok(JSON.stringify({
        provider: 'minio',
        endpoint: 'https://storage.example.test',
        region: 'eu-central-1',
        bucket: 'creator-files',
        accessKeyId: 'access-key',
        secretAccessKey: 'secret-key',
      })),
    },
    storage: {
      ...deps().storage,
      presignGet: () => ok('https://download.example.test/signed-workbook'),
    },
  });

  it('serves personalised bytes only after recording the copy, with private attachment headers', async () => {
    let recorded = false;
    const response = await scopedApp('member', { overrides: {
      ...overrides(true),
      downloadPersonaliser: { personalise: async () => ok({ bytes: new Uint8Array([1, 2, 3]), contentType: 'application/pdf' }) },
      downloadCopies: { create: async () => { recorded = true; return true; }, list: async () => [] },
    } }).request(path, { headers: { host: 'acme.localhost:48730' } });
    expect(recorded).toBe(true);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="workbook.pdf"; filename*=UTF-8\'\'workbook.pdf');
    expect(response.headers.get('content-length')).toBe('3');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it.each(['recorded size', 'personalised output'])('redirects above the Vercel cap based on %s before committing a response', async (stage) => {
    const recorded: boolean[] = [];
    const limit = vercelPersonalisationMaxBytes(20 * 1024 * 1024);
    const response = await scopedApp('member', { overrides: {
      ...overrides(true),
      personalisationMaxBytes: limit,
      downloadAssets: { ...deps().downloadAssets, findById: async () => ({
        ...asset, sizeBytes: stage === 'recorded size' ? 5 * 1024 * 1024 : 1024,
      }) },
      storage: { ...deps().storage,
        presignGet: () => ok('https://download.example.test/signed-workbook'),
        list: async () => ok({ objects: [], continuationToken: null }),
        getObject: async (_input, context) => {
          if (stage === 'recorded size') throw new Error('Oversized asset must not be fetched');
          expect(context.maxBytes).toBe(limit);
          return ok(new Uint8Array([1]));
        },
      },
      downloadPersonaliser: { personalise: async (input) => {
        expect(input.context.maxBytes).toBe(limit);
        return ok({ bytes: new Uint8Array(limit + 1), contentType: 'application/pdf' });
      } },
      downloadCopies: { create: async (_tenantId, copy) => { recorded.push(copy.personalised); return true; }, list: async () => [] },
    } }).request(path, { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://download.example.test/signed-workbook');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(recorded).toEqual([false]);
  });

  it('rejects HEAD without fetching bytes, personalising or issuing a copy', async () => {
    const unexpected = async (): Promise<never> => { throw new Error('HEAD must not issue a download'); };
    const response = await scopedApp('member', { overrides: {
      ...overrides(true),
      storage: { ...deps().storage, getObject: unexpected },
      downloadPersonaliser: { personalise: unexpected },
      downloadCopies: { create: unexpected, list: async () => [] },
    } }).request(path, { method: 'HEAD', headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });

  it('restricts copy lookup to order-reading staff and scopes it to the resolved tenant', async () => {
    const calls: string[] = [];
    const lookupOverrides: Partial<AppDeps> = { downloadCopies: {
      create: async () => true, list: async (tenantId) => { calls.push(tenantId); return []; },
    } };
    const lookup = `${API_PATHS.downloadCopies}?memberId=member-1`;
    expect((await scopedApp('member', { overrides: lookupOverrides }).request(lookup, { headers: { host: 'acme.localhost:48730' } })).status).toBe(403);
    const response = await scopedApp('owner', { overrides: lookupOverrides }).request(lookup, { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(calls).toEqual([acme.id]);
  });

  it('redirects a purchased download to its signed object URL', async () => {
    const response = await scopedApp('member', { overrides: overrides(true) }).request(path, {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://download.example.test/signed-workbook');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('serializes the product download limit and size threshold for staff downloads', async () => {
    const base = deps();
    const limit = 4096;
    const equalLimit = { ...asset, id: 'equal-limit', lineageId: 'equal-limit', sizeBytes: limit };
    const aboveLimit = { ...asset, id: 'above-limit', lineageId: 'above-limit', sizeBytes: limit + 1 };
    const app = scopedApp('owner', { overrides: {
      personalisationMaxBytes: limit,
      products: { ...base.products, findById: async () => downloadProduct },
      downloadAssets: { ...base.downloadAssets, listByProduct: async () => [equalLimit, aboveLimit] },
    } });
    const response = await app.request(API_PATHS.productDownloadAssets.replace(':productId', downloadProduct.id), {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        personalisationMaxBytes: limit,
        assets: [
          { id: 'equal-limit', personalisationSizeExceeded: false },
          { id: 'above-limit', personalisationSizeExceeded: true },
        ],
      },
    });
  });

  it('returns 403 for an unentitled member', async () => {
    const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  const browserAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

  it('sends a failed browser download back to My products with a fixed error code and the product', async () => {
    const forbidden = await scopedApp('member', { overrides: overrides(false) }).request(path, {
      headers: { host: 'acme.localhost:48730', accept: browserAccept },
    });
    expect(forbidden.status).toBe(303);
    expect(forbidden.headers.get('location')).toBe(`/my/products?downloadError=no_access&product=${downloadProduct.id}&asset=${asset.id}`);
    expect(forbidden.headers.get('cache-control')).toBe('no-store');
    expect(await forbidden.text()).toBe('');

    const missing = await scopedApp('member', { overrides: {
      ...overrides(true),
      downloadAssets: { ...deps().downloadAssets, findById: async () => null },
    } }).request(path, { headers: { host: 'acme.localhost:48730', accept: browserAccept } });
    expect(missing.status).toBe(303);
    expect(missing.headers.get('location')).toBe(`/my/products?downloadError=not_found&product=${downloadProduct.id}&asset=${asset.id}`);

    const unconfigured = await scopedApp('member', { overrides: {
      ...overrides(true),
      secretResolver: { resolve: async () => err(notFound('No storage configuration')) },
    } }).request(path, { headers: { host: 'acme.localhost:48730', accept: browserAccept } });
    expect(unconfigured.status).toBe(303);
    expect(unconfigured.headers.get('location')).toBe(`/my/products?downloadError=failed&product=${downloadProduct.id}&asset=${asset.id}`);
  });

  it('never reflects an unsafe product or asset reference into the failure redirect', async () => {
    const response = await scopedApp('member', { overrides: overrides(false) }).request(
      API_PATHS.memberProductDownload.replace(':productId', 'bad%20id%3Cscript%3E').replace(':assetId', asset.id),
      { headers: { host: 'acme.localhost:48730', accept: browserAccept } },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/my/products?downloadError=no_access');
  });

  it('keeps the JSON envelope for clients that ask for JSON', async () => {
    for (const accept of ['application/json', 'application/json, text/html', '*/*', undefined]) {
      const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
        headers: { host: 'acme.localhost:48730', ...(accept === undefined ? {} : { accept }) },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
  });

  it('keeps the JSON envelope when text/html is refused with q=0 or only named inside another media type', async () => {
    for (const accept of ['text/html;q=0, */*', 'text/html; q=0.0, application/xml', 'application/vnd.example+text/html', 'text/html-fragment']) {
      const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
        headers: { host: 'acme.localhost:48730', accept },
      });
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type')).toBe('application/json');
    }
  });

  it('prefers a browser redirect when text/html outranks application/json', async () => {
    const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
      headers: { host: 'acme.localhost:48730', accept: 'application/json;q=0.5, text/html' },
    });
    expect(response.status).toBe(303);
  });

  it('ranks text/html and application/json by their most specific matching range', async () => {
    const cases = [
      { accept: 'application/*;q=1, text/html;q=0.5', status: 403 },
      { accept: 'text/*;q=1, application/json;q=0.5', status: 303 },
      { accept: '*/*;q=0.1, text/html;q=0', status: 403 },
    ];
    for (const { accept, status } of cases) {
      const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
        headers: { host: 'acme.localhost:48730', accept },
      });
      expect({ accept, status: response.status }).toEqual({ accept, status });
      if (status === 403) expect(response.headers.get('content-type')).toBe('application/json');
    }
  });

  it('gives a plain representation no quality from a range that requires other media type parameters', async () => {
    const cases = [
      { accept: 'text/*;profile=legacy, application/json;q=0.5', status: 403 },
      { accept: 'text/html;level=1, application/json;q=0.5', status: 403 },
      { accept: browserAccept, status: 303 },
      { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7', status: 303 },
      { accept: 'text/html;q=0.9;ext=1, application/json;q=0.5', status: 303 },
      { accept: 'application/json;profile="one,text/html,two", application/json;q=0.5', status: 403 },
      { accept: 'application/json;profile="a\\",text/html,tail", application/json;q=0.5', status: 403 },
    ];
    for (const { accept, status } of cases) {
      const response = await scopedApp('member', { overrides: overrides(false) }).request(path, {
        headers: { host: 'acme.localhost:48730', accept },
      });
      expect({ accept, status: response.status }).toEqual({ accept, status });
      if (status === 403) expect(response.headers.get('content-type')).toBe('application/json');
    }
  });

  it('sends a signed-out browser download to sign-in with a return to My products', async () => {
    const anonymous = { authPort: { ...deps().authPort, getAuthenticatedUser: async () => null } };
    const browser = await scopedApp('none', { overrides: { ...overrides(true), ...anonymous } }).request(path, {
      headers: { host: 'acme.localhost:48730', accept: browserAccept },
    });
    expect(browser.status).toBe(303);
    expect(browser.headers.get('location')).toBe('/login?returnTo=%2Fmy%2Fproducts');
    expect(new URL(browser.headers.get('location') ?? '', 'https://acme.test').origin).toBe('https://acme.test');

    const api = await scopedApp('none', { overrides: { ...overrides(true), ...anonymous } }).request(path, {
      headers: { host: 'acme.localhost:48730', accept: 'application/json' },
    });
    expect(api.status).toBe(401);
    expect(await api.json()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('still redirects a successful browser download to its signed object URL', async () => {
    const response = await scopedApp('member', { overrides: overrides(true) }).request(path, {
      headers: { host: 'acme.localhost:48730', accept: browserAccept },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://download.example.test/signed-workbook');
  });

  it('accepts legacy bodyless completion and rejects malformed version JSON', async () => {
    const app = scopedApp('owner', { overrides: overrides(true) });
    const completePath = API_PATHS.productDownloadComplete
      .replace(':productId', downloadProduct.id).replace(':assetId', asset.id);
    const headers = { host: 'acme.localhost:48730' };
    const legacy = await app.request(completePath, { method: 'POST', headers });
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toMatchObject({ ok: true, data: { asset: { id: asset.id, versionNumber: 1 } } });
    const malformed = await app.request(completePath, { method: 'POST', headers, body: '{' });
    expect(malformed.status).toBe(400);
  });

  it('serializes buyer history with protected paths, size threshold flags and no storage keys', async () => {
    const base = deps();
    const limit = 4096;
    const previous = { ...asset, supersededAt: '1998-08-01T00:00:00.000Z', sizeBytes: limit };
    const latest = { ...asset, id: 'download-v2', versionNumber: 2, versionNote: 'Errata', sizeBytes: limit + 1 };
    const app = scopedApp('member', { overrides: {
      personalisationMaxBytes: limit,
      grants: {
        ...base.grants,
        listGrantedProducts: async () => [downloadProduct],
        listForMemberWithProductNames: async () => [{
          mode: 'live', id: grant.id, productId: downloadProduct.id, productName: downloadProduct.title,
          source: 'stripe', startsAt: grant.startsAt, expiresAt: null, active: true,
        }],
      },
      downloadAssets: { ...base.downloadAssets, listReadyByProduct: async () => [previous, latest] },
    } });
    const response = await app.request(API_PATHS.myProducts, { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ ok: true, data: { products: [{ downloads: [{
      id: latest.id, lineageId: asset.lineageId, versionNumber: 2, versionNote: 'Errata',
      personalisationSizeExceeded: true,
      downloadPath: '/api/my/products/digital-download/downloads/download-v2',
      previousVersions: [{
        id: asset.id,
        downloadPath: path,
        supersededAt: previous.supersededAt,
        personalisationSizeExceeded: false,
      }],
    }] }] } });
    expect(JSON.stringify(body)).not.toContain('storageKey');
    expect(JSON.stringify(body)).not.toContain('replacesAssetId');
  });

  it('serializes exactly the member allowlist and preserves the full staff payload', async () => {
    const base = deps();
    const overrides = {
      personalisationMaxBytes: 12_345,
      tenants: { ...base.tenants, findSettings: async () => completeSettings },
    };
    const headers = { host: 'acme.localhost:48730' };
    const memberApp = scopedApp('member', { overrides });
    const member = await memberApp.request(API_PATHS.memberSettings, { headers });
    expect(member.status).toBe(200);
    expect(await member.json()).toEqual({ ok: true, data: memberSettingsProjection });
    const forbidden = await memberApp.request(API_PATHS.tenantSettings, { headers });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    for (const scope of ['staff', 'owner'] as const) {
      const app = scopedApp(scope, { overrides });
      const staff = await app.request(API_PATHS.tenantSettings, { headers });
      expect(staff.status).toBe(200);
      expect(await staff.json()).toEqual({ ok: true, data: {
        settings: { ...completeSettings, supportConfigured: true },
        personalisationMaxBytes: overrides.personalisationMaxBytes,
      } });
      const memberView = await app.request(API_PATHS.memberSettings, { headers });
      expect(await memberView.json()).toEqual({ ok: true, data: memberSettingsProjection });
    }
  });

  it('requires tenant membership for the member settings route', async () => {
    const response = await scopedApp('none').request(API_PATHS.memberSettings, {
      headers: { host: 'acme.localhost:48730' },
    });
    expect(response.status).toBe(403);
  });

});

describe('public tenant image asset route', () => {
  const file = '00000000-0000-4000-8000-000000000001.png';
  const path = API_PATHS.publicImageAsset
    .replace(':kind', 'logo')
    .replace(':file', file);
  const storageSecret = JSON.stringify({
    provider: 'minio',
    endpoint: 'https://storage.example.test',
    region: 'eu-central-1',
    bucket: 'private-assets',
    accessKeyId: 'access-key',
    secretAccessKey: 'secret-key',
  });

  it('redirects to a signed private object with short public caching', async () => {
    const base = deps();
    const app = scopedApp('none', {
      overrides: {
        secretResolver: { resolve: async () => ok(storageSecret) },
        storage: {
          ...base.storage,
          presignGet: () => ok('https://storage.example.test/signed-private-image'),
        },
      },
    });
    const response = await app.request(path, {
      headers: { host: 'acme.localhost:48730', origin: 'https://store.example.test' },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://storage.example.test/signed-private-image');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(response.headers.get('vary')).toBe(`Host, ${TENANT_HEADER}`);
  });

  it.each([API_PATHS.health, API_PATHS.publicOffer])('keeps the default resource policy on %s', async (otherPath) => {
    const response = await scopedApp('none').request(otherPath, {
      headers: { host: 'acme.localhost:48730', origin: 'https://store.example.test' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it.each([
    ['POST', path],
    ['OPTIONS', path],
    ['GET', `${path}/extra`],
    ['GET', '/api/public/assets'],
    ['GET', '/api/public/assets/logo/'],
    ['GET', '/api/public/assets//file.png'],
  ])('keeps the default resource policy on unmatched %s %s', async (method, otherPath) => {
    const response = await scopedApp('none').request(otherPath, {
      method,
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('returns only a not-found envelope when storage is unconfigured', async () => {
    const app = scopedApp('none', {
      overrides: {
        secretResolver: { resolve: async () => err(notFound('private bucket configuration missing')) },
      },
    });
    const response = await app.request(path, { headers: { host: 'acme.localhost:48730' } });
    const body = await response.text();

    expect(response.status).toBe(404);
    expect(JSON.parse(body)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(body).not.toContain('bucket');
    expect(body).not.toContain('configuration');
  });

  it.each([
    API_PATHS.publicImageAsset.replace(':kind', 'downloads').replace(':file', file),
    API_PATHS.publicImageAsset.replace(':kind', 'logo').replace(':file', 'invalid.gif'),
  ])('returns not found for malformed public asset parameters', async (invalidPath) => {
    const response = await scopedApp('none').request(invalidPath, {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('does not leak a private bucket signing failure', async () => {
    const base = deps();
    const app = scopedApp('none', {
      overrides: {
        secretResolver: { resolve: async () => ok(storageSecret) },
        storage: {
          ...base.storage,
          presignGet: () => err(internal('private bucket returned HTTP 403')),
        },
      },
    });
    const response = await app.request(path, { headers: { host: 'acme.localhost:48730' } });
    const body = await response.text();

    expect(response.status).toBe(404);
    expect(body).not.toContain('403');
    expect(body).not.toContain('bucket');
  });
});

describe('new route authorization', () => {
  const headers = {
    host: 'acme.localhost:48730',
    'content-type': 'application/json',
  };

  it('allows only owners to change checkout appearance through tenant settings', async () => {
    for (const role of ['owner', 'staff', 'member', 'none'] as const) {
      const response = await scopedApp(role).request(API_PATHS.tenantSettingsUpdate, {
        method: 'POST', headers,
        body: JSON.stringify({ checkoutAppearance: { displayName: 'Studio', buttonColor: '#123456' } }),
      });
      expect(response.status).toBe(role === 'owner' ? 200 : 403);
      if (role === 'owner') expect(await response.json()).toMatchObject({
        ok: true, data: { settings: { checkoutAppearance: { displayName: 'Studio', buttonColor: '#123456' } } },
      });
    }
  });

  it('stores normalized checkout return origins for owners and refuses entries that are not exact https origins', async () => {
    const save = (checkoutReturnOrigins: unknown) => scopedApp('owner').request(API_PATHS.tenantSettingsUpdate, {
      method: 'POST', headers, body: JSON.stringify({ checkoutReturnOrigins }),
    });
    const saved = await save(['https://Shop.Example.Test/', 'https://shop.example.test:8443']);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, data: { settings: { checkoutReturnOrigins: ['https://shop.example.test', 'https://shop.example.test:8443'] } } });
    for (const invalid of [
      ['https://shop.example.test/cart'], ['https://*.example.test'], ['http://shop.example.test'],
      Array.from({ length: 6 }, (_, index) => `https://shop${String(index)}.example.test`),
    ]) {
      const refused = await save(invalid);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
  });

  it('serves a tenant-scoped import audit only to the owner', async () => {
    const base = deps();
    const key: TenantApiKey = {
      id: 'audit-key', tenantId: 't-acme', name: 'Migration', keyHash: 'hash:audit',
      scopes: ['import:users'], createdAt: '1998-08-01T00:00:00.000Z',
      expiresAt: '1998-08-20T00:00:00.000Z', revokedAt: null,
    };
    const event: ImportAuditEvent = {
      id: 'audit-event', tenantId: 't-acme', apiKeyId: key.id, kind: 'member',
      importKey: 'member-source', resourceId: 'member-source', action: 'created',
      payloadHash: 'a'.repeat(64), at: '1998-08-14T00:00:00.000Z',
    };
    const overrides: Partial<AppDeps> = {
      tenantApiKeys: {
        ...base.tenantApiKeys,
        listByTenant: async () => [key],
      },
      importAuditEvents: {
        ...base.importAuditEvents,
        listByApiKey: async () => ({ events: [event], nextCursor: null }),
      },
    };
    const path = API_PATHS.apiKeyImportAudit.replace(':id', key.id);
    const owner = await scopedApp('owner', { overrides }).request(path, { headers });
    const admin = await scopedApp('staff', { overrides }).request(path, { headers });

    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({
      ok: true,
      data: { events: [{ importKey: 'member-source' }], nextCursor: null },
    });
    expect(admin.status).toBe(403);
  });

  it('denies members on product-download creator routes', async () => {
    const uploadPath = API_PATHS.productDownloadUpload.replace(':productId', 'download-1');
    const deletePath = API_PATHS.productDownloadDelete
      .replace(':productId', 'download-1')
      .replace(':assetId', 'asset-1');
    const upload = await scopedApp('member').request(uploadPath, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileName: 'workbook.pdf',
        contentType: 'application/pdf',
        sizeBytes: 4096,
      }),
    });
    const remove = await scopedApp('member').request(deletePath, { method: 'DELETE', headers });

    expect(upload.status).toBe(403);
    expect(remove.status).toBe(403);
  });

  it('keeps branding image uploads owner-only', async () => {
    const base = deps();
    const overrides: Partial<AppDeps> = {
      ids: { nextId: () => '00000000-0000-4000-8000-000000000001' },
      secretResolver: {
        resolve: async () => ok(JSON.stringify({
          provider: 'minio',
          endpoint: 'https://storage.example.test',
          region: 'eu-central-1',
          bucket: 'private-assets',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        })),
      },
      storage: {
        ...base.storage,
        presignPut: () => ok('https://storage.example.test/signed-upload'),
      },
    };
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind: 'logo',
        fileName: 'logo.png',
        contentType: 'image/png',
        sizeBytes: 1024,
      }),
    };
    const owner = await scopedApp('owner', { overrides }).request(API_PATHS.brandingAssetUpload, request);
    const staff = await scopedApp('staff', { overrides }).request(API_PATHS.brandingAssetUpload, request);

    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({
      ok: true,
      data: {
        servePath: '/api/public/assets/logo/00000000-0000-4000-8000-000000000001.png',
      },
    });
    expect(staff.status).toBe(403);
  });

  it('keeps cover uploads open to staff and closed to members', async () => {
    const base = deps();
    const overrides: Partial<AppDeps> = {
      ids: { nextId: () => '00000000-0000-4000-8000-000000000001' },
      secretResolver: {
        resolve: async () => ok(JSON.stringify({
          provider: 'minio',
          endpoint: 'https://storage.example.test',
          region: 'eu-central-1',
          bucket: 'private-assets',
          accessKeyId: 'access-key',
          secretAccessKey: 'secret-key',
        })),
      },
      storage: {
        ...base.storage,
        presignPut: () => ok('https://storage.example.test/signed-upload'),
      },
    };
    const request = (kind: string) => ({
      method: 'POST',
      headers,
      body: JSON.stringify({
        kind,
        fileName: 'cover.png',
        contentType: 'image/png',
        sizeBytes: 1024,
      }),
    });
    const staffCover = await scopedApp('staff', { overrides })
      .request(API_PATHS.courseCoverUpload, request('course-cover'));
    const memberCover = await scopedApp('member', { overrides })
      .request(API_PATHS.productCoverUpload, request('product-cover'));
    const mismatchedKind = await scopedApp('staff', { overrides })
      .request(API_PATHS.courseCoverUpload, request('logo'));

    expect(staffCover.status).toBe(200);
    expect(await staffCover.json()).toMatchObject({
      ok: true,
      data: {
        servePath: '/api/public/assets/course-cover/00000000-0000-4000-8000-000000000001.png',
      },
    });
    expect(memberCover.status).toBe(403);
    expect(mismatchedKind.status).toBe(400);
  });

  it('denies members and permits staff on post pinning', async () => {
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({ postId: 'post-1', pinned: true }),
    };

    expect((await scopedApp('member').request(API_PATHS.postsPin, request)).status).toBe(403);
    expect((await scopedApp('staff').request(API_PATHS.postsPin, request)).status).toBe(200);
  });

  it('permits tenant actors to report posts', async () => {
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({ postId: 'post-1', reason: 'spam' }),
    };

    expect((await scopedApp('member').request(API_PATHS.postsReport, request)).status).toBe(200);
    expect((await scopedApp('staff').request(API_PATHS.postsReport, request)).status).toBe(200);
    expect((await scopedApp('none').request(API_PATHS.postsReport, request)).status).toBe(403);
  });

  it('restricts report queue access to staff', async () => {
    const request = { method: 'GET', headers };

    expect((await scopedApp('member').request(API_PATHS.reports, request)).status).toBe(403);
    expect((await scopedApp('staff').request(API_PATHS.reports, request)).status).toBe(200);
    expect((await scopedApp('none').request(API_PATHS.reports, request)).status).toBe(403);
  });

  it('restricts report resolution to staff', async () => {
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({ reportId: 'report-1', action: 'dismiss' }),
    };

    expect((await scopedApp('member').request(API_PATHS.reportResolve, request)).status).toBe(403);
    expect((await scopedApp('staff').request(API_PATHS.reportResolve, request)).status).toBe(200);
    expect((await scopedApp('none').request(API_PATHS.reportResolve, request)).status).toBe(403);
  });

  it('restricts member bans to staff', async () => {
    const request = {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', banned: true, reason: 'Repeated abuse' }),
    };

    expect((await scopedApp('member').request(API_PATHS.memberBan, request)).status).toBe(403);
    expect((await scopedApp('staff').request(API_PATHS.memberBan, request)).status).toBe(200);
    expect((await scopedApp('none').request(API_PATHS.memberBan, request)).status).toBe(403);
  });

  it('returns the banned code when a suspended member creates a post', async () => {
    const response = await scopedApp('banned-member').request(API_PATHS.postsCreate, {
      method: 'POST',
      headers,
      body: JSON.stringify({ contextKind: 'space', contextId: 'space-1', body: 'A new post' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'banned' } });
  });

  it('returns the banned code when a suspended member reports a post', async () => {
    const response = await scopedApp('banned-member').request(API_PATHS.postsReport, {
      method: 'POST',
      headers,
      body: JSON.stringify({ postId: 'post-1', reason: 'spam' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'banned' } });
  });

  it('maps a tombstoned grant mutation to conflict', async () => {
    const response = await scopedApp('staff', {
      memberDeletedAt: '1998-07-12T00:00:00.000Z',
    }).request(API_PATHS.grantsCreate, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', productId: 'acme-published' }),
    });

    expect(response.status).toBe(409);
  });

  it('serves and revokes only the caller own account sessions', async () => {
    const base = deps();
    const revokeSessions = vi.fn(async () => undefined);
    const authPort: AppDeps['authPort'] = {
      ...base.authPort,
      getAuthenticatedUser: async () => ({
        sessionId: 'session-1',
        userId: 'user-1',
        email: 'user@acme.test',
        name: 'User',
        emailVerified: true,
        image: null,
      }),
      listSessions: async () => [
        {
          id: 'session-1',
          createdAt: '1998-07-12T00:00:00.000Z',
          lastActiveAt: '1998-07-12T00:00:00.000Z',
          userAgent: 'Chrome/140',
        },
        {
          id: 'session-2',
          createdAt: '1998-07-11T00:00:00.000Z',
          lastActiveAt: '1998-07-11T00:00:00.000Z',
          userAgent: null,
        },
      ],
      revokeSessions,
    };

    const listed = await scopedApp('member', { overrides: { authPort } })
      .request(API_PATHS.accountSessions, { headers });
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject({
      data: { sessions: [{ id: 'session-1', current: true }, { id: 'session-2', current: false }] },
    });

    const revoked = await scopedApp('staff', { overrides: { authPort } })
      .request(API_PATHS.accountSessionsRevokeOthers, { method: 'POST', headers });
    expect(revoked.status).toBe(200);
    expect(revokeSessions).toHaveBeenCalledExactlyOnceWith('user-1', ['session-2']);

    expect(
      (await scopedApp('none', { overrides: { authPort } })
        .request(API_PATHS.accountSessions, { headers })).status,
    ).toBe(403);
  });

  it('serves the caller own sign-in mail evidence through the proxy that hides the operator routes', async () => {
    const send: EmailSendProjection = {
      id: 'auth-send-1', tenantId: acme.id, kind: 'transactional', recipient: 'user@acme.test',
      subject: 'auth-magic-link', sourceKind: 'auth-magic-link', source: 'auth-magic-link', sourceApp: null,
      status: 'sent', skipReason: null, failureCode: null, failureMessage: null,
      deliveryStatus: null, deliveryOccurredAt: null, campaignId: null, campaignName: null,
      sesMessageId: 'provider-message-1', transport: 'platform',
      createdAt: '1998-07-12T00:00:01.000Z', sentAt: '1998-07-12T00:00:02.000Z',
    };
    const marketing = marketingDeps();
    const listForMember = vi.fn(async () => [send]);
    marketing.emailSends.listForMember = listForMember;
    const appFor = (scope: 'none' | 'member', environment: string) => scopedApp(scope, {
      marketing,
      overrides: {
        internalRoutesProxyHeader: 'x-forwarded-for',
        deploymentIdentity: { ...deps().deploymentIdentity, environment },
      },
    });
    const proxied = { headers: { ...headers, 'x-forwarded-for': '203.0.113.7' } };
    const query = 'since=1998-07-12T00:00:00.000Z';

    const own = await appFor('member', 'staging')
      .request(`${API_PATHS.ownSignInMailLatest}?${query}`, proxied);
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      ok: true,
      data: {
        status: 'sent',
        kind: 'magic-link',
        queuedAt: '1998-07-12T00:00:01.000Z',
        settledAt: '1998-07-12T00:00:02.000Z',
      },
    });
    expect(listForMember).toHaveBeenCalledExactlyOnceWith(acme.id, { memberId: 'member-1', email: 'user@acme.test' });

    const statusOf = async (scope: 'none' | 'member', environment: string, path: string) =>
      (await appFor(scope, environment).request(path, proxied)).status;
    const ownPath = `${API_PATHS.ownSignInMailLatest}?${query}`;
    expect(await statusOf('member', 'staging', `${API_PATHS.authSendLogLatest}?tenant=acme&kind=magic-link&${query}`)).toBe(404);
    expect(await statusOf('member', 'production', ownPath)).toBe(404);
    expect(await statusOf('member', 'preview', ownPath)).toBe(404);
    expect(await statusOf('none', 'staging', ownPath)).toBe(403);
    expect(await statusOf('member', 'staging', `${ownPath}&email=other@acme.test`)).toBe(400);
    const anonymous = scopedApp('member', {
      marketing,
      overrides: {
        authPort: { ...deps().authPort, getAuthenticatedUser: async () => null },
        deploymentIdentity: { ...deps().deploymentIdentity, environment: 'staging' },
      },
    });
    expect((await anonymous.request(ownPath, proxied)).status).toBe(401);
    expect(listForMember).toHaveBeenCalledTimes(1);
  });

  it('sends the address change link to the canonical workspace origin whatever the request headers say', async () => {
    const sendEmailChangeLink = vi.fn<AppDeps['accountEmailChange']['auth']['sendEmailChangeLink']>(async () => undefined);
    const replacePending = vi.fn<AppDeps['accountEmailChange']['requests']['replacePending']>(async () => undefined);
    const base = deps();
    const accountEmailChange: AppDeps['accountEmailChange'] = {
      ...base.accountEmailChange,
      auth: { verifyPassword: async () => 'verified', sendEmailChangeLink },
      requests: { ...base.accountEmailChange.requests, replacePending },
      tokens: { issue: () => ({ token: 'opaque-token', tokenHash: 'a'.repeat(64) }), digest: (value) => `digest:${value}` },
    };
    const app = scopedApp('member', { overrides: { accountEmailChange } });
    const hostileHeaders = { ...headers, origin: 'https://attacker.example', 'x-forwarded-host': 'attacker.example', referer: 'https://attacker.example/' };

    const redirected = await app.request(API_PATHS.accountEmailChangeRequest, {
      method: 'POST', headers: hostileHeaders,
      body: JSON.stringify({ newEmail: 'next@example.test', password: 'secret', redirect: 'https://attacker.example' }),
    });
    expect(redirected.status).toBe(400);
    expect(sendEmailChangeLink).not.toHaveBeenCalled();

    const response = await app.request(API_PATHS.accountEmailChangeRequest, {
      method: 'POST', headers: { ...headers, 'x-forwarded-host': 'attacker.example' },
      body: JSON.stringify({ newEmail: 'Next@Example.test', password: 'secret' }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toEqual({ ok: true, data: { requested: true } });
    expect(replacePending).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: 'user-1', tenantId: acme.id, newEmail: 'next@example.test' }));
    const link = sendEmailChangeLink.mock.calls[0]?.[0];
    expect(link?.to).toBe('next@example.test');
    expect(link?.message.html).toContain('http://acme.localhost:48730/confirm-email-change#token=opaque-token');
    expect(JSON.stringify(link)).not.toContain('attacker.example');

    expect((await scopedApp('none', { overrides: { accountEmailChange } }).request(API_PATHS.accountEmailChangeRequest, {
      method: 'POST', headers, body: JSON.stringify({ newEmail: 'next@example.test', password: 'secret' }),
    })).status).toBe(403);
  });

  it('confirms an address change only for the workspace that issued it and never redirects', async () => {
    const notices: EmailOutboxEnqueueInput[] = [];
    const apply = vi.fn<AppDeps['accountEmailChange']['requests']['apply']>(async ({ notice }) => {
      const changed = {
        status: 'changed', userId: 'user-1', tenantId: acme.id, memberId: 'member-1', previousEmail: 'user@acme.test', newEmail: 'next@example.test', language: 'en',
      } as const;
      notices.push(notice(changed));
      return changed;
    });
    const dispatchEmail = vi.fn<AppDeps['dispatchEmail']>();
    const base = deps();
    const overrides: Partial<AppDeps> = {
      accountEmailChange: {
        ...base.accountEmailChange,
        requests: {
          ...base.accountEmailChange.requests,
          findPending: async () => ({ userId: 'user-1', tenantId: acme.id, newEmail: 'next@example.test', expiresAt: '2999-01-01T00:00:00.000Z' }),
          apply,
        },
      },
      dispatchEmail,
    };
    const token = 'A'.repeat(43);
    const confirm = (host: string, extra: Record<string, string> = {}) => buildApp({ ...base, ...overrides }).request(API_PATHS.accountEmailChangeConfirm, {
      method: 'POST', headers: { host, 'content-type': 'application/json', ...extra }, body: JSON.stringify({ token }),
    });

    const elsewhere = await confirm('globex.localhost:48730');
    expect(elsewhere.status).toBe(404);
    expect(apply).not.toHaveBeenCalled();

    const response = await confirm('acme.localhost:48730', { origin: 'http://acme.localhost:48730' });
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toEqual({ ok: true, data: { changed: true, signInRequired: true } });
    expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tokenHash: `digest:${token}`, tenantId: acme.id }));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.to).toBe('user@acme.test');
    expect(JSON.stringify(notices[0]?.payload)).not.toContain('next@example.test');
    expect(dispatchEmail).toHaveBeenCalledOnce();
  });

  it('allows members and staff to export their own data', async () => {
    expect(
      (await scopedApp('member').request(API_PATHS.memberDataExport, { headers })).status,
    ).toBe(200);
    expect(
      (await scopedApp('staff').request(API_PATHS.memberDataExport, { headers })).status,
    ).toBe(200);
    expect(
      (await scopedApp('none').request(API_PATHS.memberDataExport, { headers })).status,
    ).toBe(403);
  });

  it('enforces member and staff erasure-request scopes', async () => {
    const memberApp = scopedApp('member');
    const staffApp = scopedApp('staff');
    const noneApp = scopedApp('none');
    expect(
      (await memberApp.request(API_PATHS.memberErasureRequest, { headers })).status,
    ).toBe(200);
    expect(
      (
        await memberApp.request(API_PATHS.memberErasureRequest, {
          method: 'POST',
          headers,
          body: JSON.stringify({ confirmEmail: 'user@acme.test' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await memberApp.request(API_PATHS.memberErasureRequest, {
          method: 'DELETE',
          headers,
        })
      ).status,
    ).toBe(404);
    expect(
      (await staffApp.request(API_PATHS.memberErasureRequest, { headers })).status,
    ).toBe(200);
    expect(
      (await noneApp.request(API_PATHS.memberErasureRequest, { headers })).status,
    ).toBe(403);
    expect(
      (await staffApp.request(API_PATHS.memberErasureRequests, { headers })).status,
    ).toBe(200);
    expect(
      (await memberApp.request(API_PATHS.memberErasureRequests, { headers })).status,
    ).toBe(403);
    expect(
      (
        await staffApp.request(
          API_PATHS.memberErasureReject.replace(':requestId', 'request-1'),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ note: 'Accounting retention' }),
          },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await memberApp.request(
          API_PATHS.memberErasureReject.replace(':requestId', 'request-1'),
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ note: 'No' }),
          },
        )
      ).status,
    ).toBe(403);
  });

  it('denies support messages from a session without member or staff scope', async () => {
    const response = await scopedApp('none').request(API_PATHS.supportMessage, {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'Help', body: 'Body' }),
    });

    expect(response.status).toBe(403);
  });

  it('permits members to send support messages', async () => {
    const response = await scopedApp('member').request(API_PATHS.supportMessage, {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'Help', body: 'Body' }),
    });

    expect(response.status).toBe(200);
  });

  it('answers a support message that cannot be queued with the generic internal error and logs the cause with the workspace', async () => {
    const errors: string[] = [];
    const base = deps();
    const response = await scopedApp('member', {
      overrides: {
        emailOutbox: { ...base.emailOutbox, enqueue: async () => err(internal('Could not enqueue email: Failed query: insert into "email_outbox" ("id") values ($1)\nparams: member@example.org')) },
        logger: { error: (message) => errors.push(message), warn: () => undefined },
      },
    }).request(API_PATHS.supportMessage, {
      method: 'POST',
      headers,
      body: JSON.stringify({ subject: 'Help', body: 'Body' }),
    });

    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: { code: 'internal', message: 'Internal error' } });
    expect(text).not.toContain('email_outbox');
    expect(text).not.toContain('enqueue');
    expect(errors).toEqual([`[support-message] tenant=${acme.id} error=internal:Could not enqueue email: Failed query: insert into "email_outbox" ("id") values ($1)`]);
  });

  it('answers a direct message send that fails on the server with the generic internal error and logs the cause with the workspace', async () => {
    const errors: string[] = [];
    dmSend.answer = err(internal('Could not store the message: Failed query: insert into "dm_messages" ("id") values ($1)\nparams: member@example.org'));
    try {
      const response = await scopedApp('member', {
        overrides: { logger: { error: (message) => errors.push(message), warn: () => undefined } },
      }).request(API_PATHS.messagesSend, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId: 'conversation-1', body: 'Hello' }),
      });

      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ ok: false, error: { code: 'internal', message: 'Internal error' } });
      expect(text).not.toContain('dm_messages');
      expect(text).not.toContain('member@example.org');
      expect(errors).toEqual([`[dm-message] tenant=${acme.id} error=internal:Could not store the message: Failed query: insert into "dm_messages" ("id") values ($1)`]);
    } finally {
      dmSend.answer = null;
    }
  });

  it('denies members and permits staff on order reconciliation', async () => {
    expect(
      (await scopedApp('member').request(API_PATHS.ordersReconciliation, { headers })).status,
    ).toBe(403);
    expect(
      (await scopedApp('staff').request(API_PATHS.ordersReconciliation, { headers })).status,
    ).toBe(200);
  });

  it('denies members and permits staff on the payments that could not be recorded', async () => {
    expect(
      (await scopedApp('member').request(API_PATHS.paymentEventRejections, { headers })).status,
    ).toBe(403);
    expect(
      (await scopedApp('staff').request(API_PATHS.paymentEventRejections, { headers })).status,
    ).toBe(200);
  });

  it('restricts storage probing and configuration to an owner', async () => {
    const body = JSON.stringify({
      provider: 'minio',
      endpoint: 'http://127.0.0.1:19000',
      region: 'us-east-1',
      bucket: 'together-test',
      accessKeyId: 'minio-access',
      secretAccessKey: 'minio-secret',
    });
    const request = { method: 'POST', headers, body };

    expect((await scopedApp('staff').request(API_PATHS.storageProbe, request)).status).toBe(403);
    expect((await scopedApp('staff').request(API_PATHS.storageConfigure, request)).status).toBe(403);
    expect((await scopedApp('owner').request(API_PATHS.storageProbe, request)).status).toBe(200);

    const configured = await scopedApp('owner').request(API_PATHS.storageConfigure, request);
    expect(configured.status).toBe(200);
    const payload = await configured.json();
    expect(payload).toMatchObject({
      ok: true,
      data: {
        diagnostic: { code: 'storage.available' },
        secret: { key: 's3.configuration', maskedPreview: '••••' },
      },
    });
    expect(JSON.stringify(payload)).not.toContain('minio-access');
    expect(JSON.stringify(payload)).not.toContain('minio-secret');
  });

  it('probes storage CORS on the resolved tenant origin instead of the request host', async () => {
    const base = deps();
    const probedOrigins: string[][] = [];
    const overrides: Partial<AppDeps> = {
      storage: {
        ...base.storage,
        probe: async (_configuration, corsOrigins) => {
          probedOrigins.push(corsOrigins ?? []);
          return ok({ code: 'storage.available', message: 'Storage is available.' });
        },
      },
    };
    const request = {
      method: 'POST',
      body: JSON.stringify({
        provider: 'minio',
        endpoint: 'http://127.0.0.1:19000',
        region: 'us-east-1',
        bucket: 'together-test',
        accessKeyId: 'minio-access',
        secretAccessKey: 'minio-secret',
      }),
    };

    const spoofed = await scopedApp('owner', { overrides }).request(API_PATHS.storageProbe, {
      ...request,
      headers: { ...headers, host: 'acme.localhost:9999', 'x-forwarded-proto': 'https' },
    });
    const routed = await scopedApp('owner', { overrides }).request(API_PATHS.storageProbe, {
      ...request,
      headers: { ...headers, host: 'localhost:48730', [TENANT_HEADER]: 'acme' },
    });

    expect(spoofed.status).toBe(200);
    expect(routed.status).toBe(200);
    expect(probedOrigins).toEqual([
      ['http://acme.localhost:48730', 'http://localhost:48730'],
      ['http://acme.localhost:48730', 'http://localhost:48730'],
    ]);
  });
});

describe('notifications stream route', () => {
  const headers = { host: 'acme.localhost:48730' };

  const missed: Notification = {
    id: 'n-missed',
    tenantId: acme.id,
    recipientUserId: 'user-1',
    kind: 'thread-reply',
    payload: {
      rootPostId: 'post-1',
      postId: 'post-2',
      contextKind: 'lesson',
      contextId: 'lesson-1',
      courseId: 'course-1',
      eventId: null,
      domain: null,
      lessonName: 'Lesson',
      authorDisplay: 'Author',
      authorAvatarUrl: null,
      snippet: 'hello',
    },
    sourceKey: null,
    readAt: null,
    createdAt: '1998-07-12T00:00:01.000Z',
  };

  interface ReplayScope {
    tenantId: string;
    recipientUserId: string;
  }

  const streamApp = (scopes: ReplayScope[]) => {
    const base = deps();
    return scopedApp('member', {
      overrides: {
        notifications: {
          ...base.notifications,
          listForRecipient: async (tenantId, query) => {
            scopes.push({ tenantId, recipientUserId: query.recipientUserId });
            return { notifications: [missed], nextCursor: null };
          },
        },
      },
    });
  };

  const readChunks = async (response: Response, count: number): Promise<string[]> => {
    const body = response.body;
    if (body === null) throw new Error('stream response had no body');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    while (chunks.length < count) {
      const { value, done } = await reader.read();
      if (done || value === undefined) break;
      chunks.push(decoder.decode(value));
    }
    await reader.cancel();
    return chunks;
  };

  it('replays from Last-Event-ID scoped to the authenticated identity', async () => {
    const scopes: ReplayScope[] = [];

    const response = await streamApp(scopes).request(API_PATHS.notificationsStream, {
      headers: { ...headers, 'last-event-id': '1998-07-12T00:00:00.000Z|n-seen' },
    });

    expect(response.status).toBe(200);
    expect(await readChunks(response, 3)).toEqual([
      'retry: 1000\n\n',
      'event: unread\ndata: {"unread":0}\n\n',
      'id: 1998-07-12T00:00:01.000Z|n-missed\nevent: notification\ndata: {"id":"n-missed","kind":"thread-reply"}\n\n',
    ]);
    expect(scopes).toEqual([{ tenantId: acme.id, recipientUserId: 'user-1' }]);
  });

  it('ignores a malformed Last-Event-ID instead of replaying', async () => {
    const scopes: ReplayScope[] = [];

    const response = await streamApp(scopes).request(API_PATHS.notificationsStream, {
      headers: { ...headers, 'last-event-id': 'n-seen' },
    });

    expect(await readChunks(response, 2)).toEqual([
      'retry: 1000\n\n',
      'event: unread\ndata: {"unread":0}\n\n',
    ]);
    expect(scopes).toEqual([]);
  });
});

describe('post search route', () => {
  it('parses repeated lesson and space filters out of the query string', async () => {
    const base = deps();
    const searches: Array<{ query: string; lessonIds: string[]; spaceIds: string[]; limit: number }> = [];
    const overrides: Partial<AppDeps> = {
      posts: {
        ...base.posts,
        search: async (_tenantId, query) => {
          searches.push(query);
          return [];
        },
      },
      spaces: {
        ...base.spaces,
        list: async () => [
          {
            id: 'space-1',
            tenantId: acme.id,
            slug: 'general',
            name: 'General',
            description: null,
            visibility: 'members',
            productIds: [],
            publicReadOnly: false,
            position: 0,
            archivedAt: null,
            createdAt: '1998-07-12T00:00:00.000Z',
          },
        ],
      },
    };
    const path = `${API_PATHS.postsSearch}?query=silnik&spaceId=space-1&spaceId=space-9`;

    const response = await scopedApp('staff', { overrides }).request(path, {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(200);
    expect(searches).toEqual([
      { query: 'silnik', lessonIds: [], spaceIds: ['space-1'], limit: 20 },
    ]);
  });
});

describe('Furgonetka webhook ingress', () => {
  it('rejects oversized notifications and does not reveal the capability in routing errors', async () => {
    const app = scopedApp('none');
    const capability = 'a'.repeat(64);
    const path = API_ROUTES.furgonetkaWebhookReceiver.path.replace(':capability', capability);
    const payload = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(16384) }) };
    expect((await app.request(path, payload)).status).toBe(413);
    const hidden = await app.request(path);
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).not.toContain(capability);
  });
});

describe('public route manifest', () => {
  it('records the approved mutating surfaces', () => {
    const mutatingSurfaces = new Set(PUBLIC_ROUTE_MANIFEST
      .filter((route) => route.mutating)
      .map((route) => route.why));

    expect(mutatingSurfaces).toEqual(new Set([
      'Rate-limited authorization request for a registered client',
      'Confidential OAuth client exchanges a single-use authorization code',
      'Unsubscribe preference changes',
      'Unsubscribe preference changes from a form post; a body of another media type answers 415 and a malformed form 400',
      'Double opt-in confirmation',
      'Amazon SNS delivery webhook',
      'Capability-scoped Furgonetka tracking signal',
      'Capability-scoped InPost ShipX tracking signal',
      'Stripe payment webhook',
      'Checkout session start',
      'Rate-limited expiry of the inline payment session recorded for a random checkout attempt id; reveals only whether one was retired',
      'Rate-limited JSON consent decision with an opaque checkout or order credential; no cross-origin writes',
      'Rate-limited direct sales-link checkout session creation',
      'Login, recovery, and magic-link authentication surface',
      'Rate-limited public signup recording contacts, consent evidence and confirmation mail requests',
      'Rate-limited survey responses with form token and honeypot checks',
      'Tenant redirects increment a rate-limited aggregate hit counter; documents of a surface the host does not serve answer 302 or 404; storefront paths answer 404 without the built-in storefront and, with it, Storefront hosts answer public HTML pages, the cart included (200 or the storefront 404 page; the cart is kept in the browser and never stored), the 302 of a product page to the hosted checkout, the /brand.css stylesheet and, under /shop/images, the bytes of the stored logo, favicon and public offer images those pages show, with an entity tag (304 when unchanged) and a request limit per client address, all built from workspace settings and the public offer; /cart?host= answers 302 to /cart on another host that serves the storefront of this workspace, passes on the rest of the query and takes the target host from the stored domains of the workspace or its platform address, never from the parameter as written; social previews remain read-only',
      'Rate-limited single-use address change confirmation with an opaque token bound to the account, the new address and the workspace',
      'Rate-limited single-use exchange of a test purchase token minted in Studio for a host-only test-mode marker of the same workspace and host; one answer for every refusal',
    ]));
  });
});

describe('platform data reset route', () => {
  const platformReset = (overrides: Partial<NonNullable<AppDeps['platformReset']>> = {}) => ({
    environment: 'staging' as const,
    ownerEmails: ['user@acme.test'],
    productionDatabaseFingerprint: null,
    dataReset: { run: async () => ({ wiped: [{ table: 'members', rows: 3 }] }) },
    audit: { record: async () => undefined },
    ...overrides,
  });

  const postReset = (overrides: Partial<AppDeps>, confirmation = 'staging') =>
    scopedApp('none', { overrides }).request(API_PATHS.platformDataReset, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation }),
    });

  it('is absent when the deployment composes no reset surface', async () => {
    const response = await postReset({});

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('is absent from the route table when no reset surface is composed', () => {
    const paths = buildApp(deps()).routes.map((route) => route.path);

    expect(paths).not.toContain(API_PATHS.platformDataReset);
  });

  const routeTableFor = (environment: { NODE_ENV: string; APP_ENV: string }) => {
    const composed = selectPlatformReset(
      {
        ...environment,
        PLATFORM_OWNER_EMAILS: 'user@acme.test',
        PRODUCTION_DATABASE_FINGERPRINT: undefined,
        DEPLOYMENT_EXPOSURE: 'private',
      },
      () => {
        const { dataReset, audit } = platformReset();
        return { dataReset, audit };
      },
    );
    return buildApp(composed === undefined ? deps() : { ...deps(), platformReset: composed })
      .routes
      .map((route) => route.path);
  };

  it('is absent from the route table when APP_ENV is production', () => {
    expect(routeTableFor({ NODE_ENV: 'production', APP_ENV: 'production' }))
      .not.toContain(API_PATHS.platformDataReset);
  });

  it.each(['staging', 'preview'])('is registered when APP_ENV is %s', (appEnv) => {
    expect(routeTableFor({ NODE_ENV: 'production', APP_ENV: appEnv }))
      .toContain(API_PATHS.platformDataReset);
  });

  it('forbids an authenticated caller outside the owner allowlist', async () => {
    const response = await postReset({
      platformReset: platformReset({ ownerEmails: ['someone-else@acme.test'] }),
    });

    expect(response.status).toBe(403);
  });

  it('reseeds for a platform owner who confirms the environment name', async () => {
    const response = await postReset({ platformReset: platformReset() });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { environment: 'staging', wiped: [{ table: 'members', rows: 3 }] },
    });
  });

  it('rejects a confirmation that is not the environment name', async () => {
    const response = await postReset({ platformReset: platformReset() }, 'production');

    expect(response.status).toBe(400);
  });
});

describe('domain provisioner selection', () => {
  it('stays manual until both the provisioner token and project are configured', () => {
    expect(selectDomainProvisioner({
      DOMAIN_PROVISIONER_TOKEN: undefined,
      DOMAIN_PROVISIONER_PROJECT_ID: undefined,
      DOMAIN_PROVISIONER_TEAM_ID: undefined,
      DOMAIN_PROVISIONER_GIT_BRANCH: undefined,
    }).provider).toBe('manual');
  });

  it('hands provisioning to the provider once the project credentials are present', () => {
    expect(selectDomainProvisioner({
      DOMAIN_PROVISIONER_TOKEN: 'token',
      DOMAIN_PROVISIONER_PROJECT_ID: 'prj_1',
      DOMAIN_PROVISIONER_TEAM_ID: 'team_1',
      DOMAIN_PROVISIONER_GIT_BRANCH: 'staging',
    }).provider).toBe('vercel');
  });
});

describe('development-only route table', () => {
  const devRoutesFor = (environment: { NODE_ENV: string; APP_ENV: string }) =>
    buildApp({
      ...deps(),
      devEndpoints: selectDevEndpoints({
        ...environment,
        SIMULATED_PAYMENTS: true,
        AUTH_DEV_EXPOSE_MAGIC_LINKS: true,
      }),
    })
      .routes
      .filter((route) => route.path.startsWith('/api/dev/'))
      .map((route) => `${route.method} ${route.path}`);

  it.each([
    ['production', { NODE_ENV: 'production', APP_ENV: 'production' }],
    ['staging', { NODE_ENV: 'production', APP_ENV: 'staging' }],
    ['preview', { NODE_ENV: 'production', APP_ENV: 'preview' }],
    ['self-host', { NODE_ENV: 'production', APP_ENV: 'self-host' }],
  ])('mounts no /api/dev route on %s even when the flags are set', (_name, environment) => {
    expect(devRoutesFor(environment)).toEqual([]);
  });

  it('mounts the full /api/dev block in local development', () => {
    expect(new Set(devRoutesFor({ NODE_ENV: 'development', APP_ENV: 'development' }))).toEqual(new Set([
      `POST ${API_PATHS.devSimulatePurchase}`,
      `GET ${API_PATHS.devMagicLink}`,
      `GET ${API_PATHS.devEmail}`,
      `POST ${API_PATHS.devGrant}`,
      `POST ${API_PATHS.devSubscriptionSimulateCycle}`,
      `POST ${API_PATHS.devSubscriptionSimulateFailure}`,
    ]));
  });
});

describe('social preview route', () => {
  it('renders tenant metadata for a crawler', async () => {
    const response = await buildApp(deps()).request('/', {
      headers: { host: 'acme.localhost:48730', 'user-agent': 'Twitterbot/1.0' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('property="og:title" content="Acme"');
  });

  it('uses the forwarded HTTPS scheme for canonical crawler metadata', async () => {
    const response = await buildApp(deps()).request('/public?draft=1', {
      headers: {
        host: 'acme.localhost:48730',
        'user-agent': 'Twitterbot/1.0',
        'x-forwarded-proto': 'https',
      },
    });

    const html = await response.text();
    expect(html).toContain('property="og:url" content="https://acme.localhost:48730/public"');
    expect(html).toContain('<link rel="canonical" href="https://acme.localhost:48730/public">');
    expect(html).not.toContain('http://acme.localhost:48730');
  });

  it('keeps production crawler metadata on HTTPS when a proxy reports HTTP', async () => {
    const app = buildApp({
      ...deps(),
      appBaseUrl: 'https://start.example.org',
      baseDomain: 'example.org',
    });
    const response = await app.request('/', {
      headers: {
        host: 'acme.example.org',
        'user-agent': 'Twitterbot/1.0',
        'x-forwarded-proto': 'http',
      },
    });

    expect(await response.text()).toContain('property="og:url" content="https://acme.example.org/"');
  });

  it.each([
    ['browser', '/', 'Mozilla/5.0', 'acme.localhost:48730'],
    ['asset', '/assets/app.js', 'Twitterbot/1.0', 'acme.localhost:48730'],
    ['unknown tenant', '/', 'Twitterbot/1.0', 'unknown.localhost:48730'],
  ])('falls through for a %s request', async (_name, path, userAgent, host) => {
    const response = await buildApp(deps()).request(path, {
      headers: { host, 'user-agent': userAgent },
    });

    expect(response.status).toBe(404);
  });
});

const robotsAllows = (robots: string, path: string): boolean => {
  const matching = [...robots.matchAll(/^(Allow|Disallow): (\S+)$/gmu)]
    .map(([, verb, pattern = '']) => ({ allowed: verb === 'Allow', pattern }))
    .filter(({ pattern }) => new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '.*')}`, 'u').test(path))
    .sort((left, right) => right.pattern.length - left.pattern.length || Number(right.allowed) - Number(left.allowed));
  return matching[0]?.allowed ?? true;
};

const previewImageOf = (html: string): URL => new URL(/<meta property="og:image" content="([^"]*)">/u.exec(html)?.[1] ?? '');

describe('tenant crawler files', () => {
  const publicCourse: Course = {
    id: 'course-public',
    tenantId: acme.id,
    name: 'Public course',
    description: '',
    imageUrl: null,
    moduleOrder: [],
    publiclyVisible: true,
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };
  const publicSpace: Space = {
    id: 'space-public',
    tenantId: acme.id,
    slug: 'public-space',
    name: 'Public space',
    description: null,
    visibility: 'members',
    productIds: [],
    publicReadOnly: true,
    position: 0,
    archivedAt: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const crawlerApp = () => {
    const base = deps({
      domains: [tenantDomainFixture({
        id: 'domain-canonical',
        tenantId: acme.id,
        domain: 'courses.example.org',
        verified: true,
      })],
    });
    return buildApp({
      ...base,
      courses: { ...base.courses, list: async () => [publicCourse] },
      spaces: { ...base.spaces, list: async () => [publicSpace] },
    });
  };

  it('serves the tenant robots policy directly to crawler user agents', async () => {
    const response = await crawlerApp().request('/robots.txt', {
      headers: { host: 'acme.localhost:48730', 'user-agent': 'Googlebot/2.1' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe([
      'User-agent: *',
      'Allow: /',
      'Allow: /my/courses/',
      'Disallow: /my/courses/*/lessons',
      'Disallow: /my',
      'Disallow: /start',
      'Disallow: /notifications',
      'Disallow: /messages',
      'Disallow: /panel',
      'Allow: /api/public/assets/',
      'Disallow: /api/public/assets/avatar/',
      'Disallow: /api',
      'Disallow: /login',
      'Sitemap: https://courses.example.org/sitemap.xml',
      '',
    ].join('\n'));
  });

  it.each([
    ['share image', { ogImageUrl: '/api/public/assets/share-image/00000000-0000-4000-8000-000000000001.png' }],
    ['logo', { logoUrl: '/api/public/assets/logo/00000000-0000-4000-8000-000000000002.png' }],
    ['logo for dark backgrounds', { logoDarkUrl: '/api/public/assets/logo-dark/00000000-0000-4000-8000-000000000003.png' }],
  ])('lets crawlers fetch the uploaded %s a link preview names', async (_name, branding) => {
    const base = deps();
    const app = buildApp({
      ...base,
      tenants: { ...base.tenants, findSettings: async () => ({ ...completeSettings, logoUrl: null, logoDarkUrl: null, ogImageUrl: null, ...branding }) },
    });
    const headers = { host: 'acme.localhost:48730', 'user-agent': 'Twitterbot/1.0' };
    const image = previewImageOf(await (await app.request('/', { headers })).text());
    const robots = await (await app.request('/robots.txt', { headers })).text();

    expect(image.pathname).toBe(Object.values(branding)[0]);
    expect(robotsAllows(robots, image.pathname)).toBe(true);
  });

  it('keeps every other API address and member avatars closed to crawlers', async () => {
    const robots = await (await crawlerApp().request('/robots.txt', { headers: { host: 'acme.localhost:48730' } })).text();
    const closed = Object.values(API_PATHS).filter((path) => path !== API_PATHS.publicImageAsset);

    expect(closed.filter((path) => robotsAllows(robots, path))).toEqual([]);
    expect(robotsAllows(robots, '/api/public/assets')).toBe(false);
    expect(robotsAllows(robots, '/api/public/assets/avatar/00000000-0000-4000-8000-000000000004.webp')).toBe(false);
  });

  it('lists public home, course and navigation spaces at the canonical origin', async () => {
    const response = await crawlerApp().request('/sitemap.xml', {
      headers: { host: 'acme.localhost:48730', 'user-agent': 'Googlebot/2.1' },
    });

    const xml = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/xml');
    expect(xml).toContain('<loc>https://courses.example.org/</loc>');
    expect(xml).toContain('<loc>https://courses.example.org/my/courses/course-public</loc>');
    expect(xml).toContain('<loc>https://courses.example.org/community/space-public</loc>');
  });

  it('uses the configured HTTPS tenant origin when no custom domain is verified', async () => {
    const base = deps();
    const app = buildApp({
      ...base,
      appBaseUrl: 'https://start.example.org',
      baseDomain: 'example.org',
      surfaceOrigins: { ...base.surfaceOrigins, appBaseUrl: 'https://start.example.org', baseDomain: 'example.org' },
    });
    const response = await app.request('/robots.txt', {
      headers: {
        host: 'untrusted.example.net',
        [TENANT_HEADER]: acme.slug,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Sitemap: https://acme.example.org/sitemap.xml');
  });

  it('lists only the HTTPS tenant home when public navigation is empty', async () => {
    const base = deps();
    const app = buildApp({
      ...base,
      appBaseUrl: 'https://start.example.org',
      baseDomain: 'example.org',
      surfaceOrigins: { ...base.surfaceOrigins, appBaseUrl: 'https://start.example.org', baseDomain: 'example.org' },
    });
    const response = await app.request('/sitemap.xml', {
      headers: {
        host: 'untrusted.example.net',
        [TENANT_HEADER]: acme.slug,
      },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      '  <url><loc>https://acme.example.org/</loc></url>',
      '</urlset>',
      '',
    ].join('\n'));
  });
});

it('hides archived courses from the sitemap until restored', async () => {
  const base = deps();
  const course: Course = {
    id: 'archived-course', tenantId: acme.id, name: 'Archived course', description: '',
    imageUrl: null, moduleOrder: [], publiclyVisible: true, legacyId: null,
    createdAt: '2026-10-11T00:00:00.000Z', archivedAt: '2026-10-11T00:00:00.000Z',
  };
  const app = buildApp({ ...base, courses: { ...base.courses, list: async () => [course] } });
  const request = () => app.request('/sitemap.xml', { headers: { host: 'acme.localhost:48730' } });
  expect(await (await request()).text()).not.toContain('/my/courses/archived-course');
  course.archivedAt = null;
  expect(await (await request()).text()).toContain('/my/courses/archived-course');
});

describe('crawler files on surface hosts', () => {
  it.each(SURFACE_SCENARIOS)('points robots and the sitemap at the member surface with $name', async (scenario) => {
    const app = buildApp(deps({ surfaces: scenario }));
    const member = surfaceOriginIn(scenario, 'member');
    const headers = { host: surfaceHostIn(scenario, 'storefront'), 'user-agent': 'Googlebot/2.1' };
    expect(await (await app.request('/robots.txt', { headers })).text()).toContain(`Sitemap: ${member}/sitemap.xml`);
    expect(await (await app.request('/sitemap.xml', { headers })).text()).toContain(`<loc>${member}/</loc>`);
  });
});

describe('tenant redirects', () => {
  const coursePagePath = '/my/courses/acme-course-js';
  const lessonPagePath = `${coursePagePath}/lessons/acme-lesson-let`;

  const redirectCourse: Course = {
    id: 'acme-course-js',
    tenantId: acme.id,
    name: 'JavaScript course',
    description: '',
    imageUrl: null,
    moduleOrder: [],
    publiclyVisible: true,
    archivedAt: null,
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const storedRedirects: TenantRedirect[] = [
    {
      id: 'redirect-course',
      tenantId: acme.id,
      fromPath: '/course/javascript',
      targetKind: 'course',
      targetId: 'acme-course-js',
      targetPath: coursePagePath,
      targetAnchor: null,
      permanent: true,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'import',
      createdBy: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-lesson',
      tenantId: acme.id,
      fromPath: '/course/javascript/let',
      targetKind: 'lesson',
      targetId: 'acme-lesson-let',
      targetPath: lessonPagePath,
      targetAnchor: null,
      permanent: false,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'import',
      createdBy: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-document',
      tenantId: acme.id,
      fromPath: '/course/lesson-1.html',
      targetKind: 'lesson',
      targetId: 'acme-lesson-let',
      targetPath: lessonPagePath,
      targetAnchor: null,
      permanent: true,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'import',
      createdBy: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-color-scheme',
      tenantId: acme.id,
      fromPath: '/color-scheme.js',
      targetKind: 'course',
      targetId: 'acme-course-js',
      targetPath: coursePagePath,
      targetAnchor: null,
      permanent: true,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'import',
      createdBy: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-printed-guide',
      tenantId: acme.id,
      fromPath: '/printed/guide',
      targetKind: 'lesson',
      targetId: 'acme-lesson-let',
      targetPath: lessonPagePath,
      targetAnchor: 'installation-notes',
      permanent: false,
      locked: true,
      hitCount: 12,
      lastHitAt: null,
      origin: 'manual',
      createdBy: 'user-owner',
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-link',
      tenantId: acme.id,
      fromPath: '/link/guide',
      targetKind: 'lesson',
      targetId: 'acme-lesson-let',
      targetPath: lessonPagePath,
      targetAnchor: null,
      permanent: false,
      locked: true,
      hitCount: 0,
      lastHitAt: null,
      origin: 'manual',
      createdBy: 'user-owner',
      createdAt: '1998-07-12T00:00:00.000Z',
    },
    {
      id: 'redirect-link-asset',
      tenantId: acme.id,
      fromPath: '/link/guide.js',
      targetKind: 'lesson',
      targetId: 'acme-lesson-let',
      targetPath: lessonPagePath,
      targetAnchor: null,
      permanent: false,
      locked: true,
      hitCount: 0,
      lastHitAt: null,
      origin: 'manual',
      createdBy: 'user-owner',
      createdAt: '1998-07-12T00:00:00.000Z',
    },
  ];

  const redirectApp = (owner: Tenant = acme, tracking?: {
    increments?: string[];
    warnings?: string[];
    failIncrement?: boolean;
    course?: Course | null;
    targetKind?: TenantRedirect['targetKind'];
    targetPath?: string;
    hitLimit?: number;
    hitClaims?: Array<{ scope: string; key: string; limit: number }>;
  }) => {
    let hitClaimCount = 0;
    const base = deps({
      domains: [tenantDomainFixture({
        id: 'domain-acme',
        tenantId: acme.id,
        domain: 'course.acme.example',
        kind: 'custom',
        verified: true,
      })],
      logger: { error: () => undefined, warn: (message) => tracking?.warnings?.push(message) },
      ...(tracking === undefined ? {} : {
        rateLimitBuckets: {
          claim: async (input) => {
            if (input.scope === 'redirect-hit') {
              tracking.hitClaims?.push({ scope: input.scope, key: input.key, limit: input.limit });
              hitClaimCount += 1;
              return hitClaimCount <= input.limit;
            }
            return true;
          },
          purgeExpired: async () => 0,
        },
      }),
    });
    const storefrontRedirects: TenantRedirect[] = ['/shop', '/shop/previous-product', '/p/old-product', '/cart'].map((fromPath) => ({
      id: `redirect-${fromPath}`,
      tenantId: owner.id,
      fromPath,
      targetKind: 'path',
      targetId: null,
      targetPath: '/my',
      targetAnchor: null,
      permanent: false,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
      origin: 'import',
      createdBy: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    }));
    const owned = [...storedRedirects, ...storefrontRedirects].map((redirect) => ({
      ...redirect,
      tenantId: owner.id,
      targetKind: tracking?.targetKind ?? redirect.targetKind,
      targetPath: tracking?.targetPath ?? redirect.targetPath,
    }));
    return buildApp({
      ...base,
      courses: {
        ...base.courses,
        findById: async (tenantId, id) => {
          const course = tracking?.course === undefined ? redirectCourse : tracking.course;
          return course !== null && course.tenantId === tenantId && course.id === id ? course : null;
        },
      },
      publicRateLimitPolicies: {
        ...base.publicRateLimitPolicies,
        redirectHitsPerRedirect: {
          ...base.publicRateLimitPolicies.redirectHitsPerRedirect,
          limit: tracking?.hitLimit ?? base.publicRateLimitPolicies.redirectHitsPerRedirect.limit,
        },
      },
      redirects: {
        ...base.redirects,
        findByFromPath: async (tenantId, fromPath) =>
          owned.find((redirect) =>
            redirect.tenantId === tenantId && redirect.fromPath === fromPath) ?? null,
        incrementHit: async (_tenantId, redirectId) => {
          tracking?.increments?.push(redirectId);
          if (tracking?.failIncrement === true) throw new Error('counter unavailable');
        },
      },
    });
  };

  const redirectGet = (path: string, host = 'acme.localhost:48730') =>
    redirectApp().request(path, { headers: { host } });

  it.each(['/shop', '/p/old-product', '/cart'])('keeps an existing reserved source %s answering on workspace and custom hosts', async (path) => {
    for (const host of ['acme.localhost:48730', 'course.acme.example']) {
      const response = await redirectGet(`${path}?ref=old&campaign=one`, host);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/my?ref=old&campaign=one');
    }
  });

  it('answers a stored storefront redirect before the Node forwarded-path not-found handler', async () => {
    const app = redirectApp();
    app.get('*', forwardedPathNotFound);
    app.get('*', (c) => c.html('<div id="root"></div>'));
    const headers = { host: 'acme.localhost:48730' };

    const stored = await app.request('/shop/previous-product?ref=old', { headers });
    expect(stored.status).toBe(302);
    expect(stored.headers.get('location')).toBe('/my?ref=old');

    const missing = await app.request('/shop/missing-product', { headers });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('404 Not Found');
  });

  it('redirects a permanent entry for good', async () => {
    const response = await redirectGet('/course/javascript');

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(coursePagePath);
  });

  it('redirects a non-permanent entry temporarily', async () => {
    const response = await redirectGet('/course/javascript/let');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(lessonPagePath);
  });

  it.each([
    ['a trailing slash', '/course/javascript/'],
    ['upper case', '/Course/JavaScript'],
    ['a repeated slash', '/course//javascript'],
  ])('normalises %s before the lookup', async (_case, path) => {
    const response = await redirectGet(path);

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(coursePagePath);
  });

  it.each(['/course/lesson-1.html', '/course/lesson-1.HTML'])(
    'redirects the document-extension source path %s',
    async (path) => {
      const response = await redirectGet(path);

      expect(response.status).toBe(301);
      expect(response.headers.get('location')).toBe(lessonPagePath);
    },
  );

  it.each(['/assets/app.js', '/color-scheme.js', '/link/guide.js', '/LINK/guide.JS'])(
    'leaves the static asset %s to the web build',
    async (path) => {
      const increments: string[] = [];
      const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];
      const response = await redirectApp(acme, { increments, hitClaims }).request(path, {
        headers: { host: 'acme.localhost:48730' },
      });

      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect(increments).toEqual([]);
      expect(hitClaims).toEqual([]);
    },
  );

  it('redirects on a verified custom domain and keeps the query string', async () => {
    const response = await redirectGet('/course/javascript/let?utm_source=newsletter', 'course.acme.example');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${lessonPagePath}?utm_source=newsletter`);
  });

  it.each([
    ['/plain/a%20b', '/plain/a%20b', '?q=%C5%BC&x[]=1&p=100%25'],
    ['/a"b<c>\\d^e`f[1]{x}|y', '/a"b<c>\\d^e`f[1]{x}|y', '?q=%C5%BC&x[]=1&p=100%25'],
    ['/a\u0001b', '/a%01b', '?q=%C5%BC&x[]=1&p=100%25'],
    ['/a\u007fb', '/a%7Fb', '?q=%C5%BC&x[]=1&p=100%25'],
    ['/caf\u00e9', '/caf%C3%A9', '?q=%C5%BC&x[]=1&p=100%25'],
    ['/\u017c[1]', '/%C5%BC%5B1%5D', '?q=%C5%BC&x%5B%5D=1&p=100%25'],
    ['/a%20\u017c', '/a%20%C5%BC', '?q=%C5%BC&x%5B%5D=1&p=100%25'],
  ])('answers the stored target %j with a sendable address and the visitor query', async (targetPath, path, query) => {
    const app = redirectApp(acme, { targetKind: 'path', targetPath });
    const headers = { host: 'acme.localhost:48730' };

    const plain = await app.request('/link/guide', { headers });
    expect(plain.status).toBe(302);
    expect(plain.headers.get('location')).toBe(path);
    const withQuery = await app.request('/link/guide?q=%C5%BC&x[]=1&p=100%25', { headers });
    expect(withQuery.headers.get('location')).toBe(`${path}${query}`);
  });

  it('increments once and places the lesson anchor after the preserved query string', async () => {
    const increments: string[] = [];
    const response = await redirectApp(acme, { increments }).request(
      '/printed/guide?edition=print',
      { headers: { host: 'acme.localhost:48730' } },
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${lessonPagePath}?edition=print#installation-notes`);
    expect(increments).toEqual(['redirect-printed-guide']);
  });

  it.each(['/link/guide', '/LINK/Guide'])(
    'answers the stored path %s and increments its hit counter',
    async (path) => {
      const increments: string[] = [];
      const response = await redirectApp(acme, { increments }).request(path, {
        headers: { host: 'acme.localhost:48730' },
      });

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(lessonPagePath);
      expect(increments).toEqual(['redirect-link']);
    },
  );

  it.each(['course', 'lesson', 'module-as-course', 'path'] as const)(
    'suppresses %s redirects while their course is archived and restores them afterward',
    async (targetKind) => {
      const course: Course = { ...redirectCourse, archivedAt: '2026-10-11T00:00:00.000Z' };
      const increments: string[] = [];
      const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];
      const app = redirectApp(acme, { course, targetKind, increments, hitClaims });
      const headers = { host: 'acme.localhost:48730' };

      const shortLink = await app.request('/link/guide', { headers });
      const oldPath = await app.request('/course/javascript', { headers });

      expect(shortLink.status).toBe(302);
      expect(shortLink.headers.get('location')).toBe('/');
      expect(oldPath.status).toBe(404);
      expect(oldPath.headers.get('location')).toBeNull();
      expect(increments).toEqual([]);
      expect(hitClaims).toEqual([]);

      course.archivedAt = null;
      const restored = await app.request('/link/guide', { headers });
      expect(restored.status).toBe(302);
      expect(restored.headers.get('location')).toBe(lessonPagePath);
      expect(increments).toEqual(['redirect-link']);
    },
  );

  it.each([
    '/offer/../my/courses/acme-course-js',
    '/offer/%2e%2e/my/courses/acme-course-js',
    '/my//courses/acme-course-js',
    '/MY/COURSES/acme-course-js',
    '/%6dy/%63ourses/acme-course-js',
    '/my/courses/%61cme-course-js/lessons/acme-lesson-let',
    '/my\\courses\\acme-course-js',
  ])('checks the normalized course target of %s', async (targetPath) => {
    const course: Course = { ...redirectCourse, archivedAt: '2026-10-11T00:00:00.000Z' };
    const increments: string[] = [];
    const app = redirectApp(acme, { course, targetKind: 'path', targetPath, increments });
    const headers = { host: 'acme.localhost:48730' };

    const archived = await app.request('/link/guide', { headers });
    expect(archived.status).toBe(302);
    expect(archived.headers.get('location')).toBe('/');
    expect(increments).toEqual([]);

    course.archivedAt = null;
    const restored = await app.request('/link/guide', { headers });
    expect(restored.status).toBe(302);
    expect(restored.headers.get('location')).toBe(targetPath);
    expect(increments).toEqual(['redirect-link']);
  });

  it('uses the same fallback for redirects whose course no longer exists', async () => {
    const increments: string[] = [];
    const app = redirectApp(acme, { course: null, increments });
    const headers = { host: 'acme.localhost:48730' };

    const shortLink = await app.request('/link/guide', { headers });
    const oldPath = await app.request('/course/javascript', { headers });

    expect(shortLink.status).toBe(302);
    expect(shortLink.headers.get('location')).toBe('/');
    expect(oldPath.status).toBe(404);
    expect(oldPath.headers.get('location')).toBeNull();
    expect(increments).toEqual([]);
  });

  it('sends a short link configured for another tenant to the workspace home without counting a hit', async () => {
    const increments: string[] = [];
    const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];
    const response = await redirectApp(globex, { increments, hitClaims }).request('/link/guide', {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/');
    expect(increments).toEqual([]);
    expect(hitClaims).toEqual([]);
  });

  it.each(['/link/guide', '/link/missing'])(
    'leaves %s unchanged on an unknown tenant host',
    async (path) => {
      const increments: string[] = [];
      const response = await redirectApp(acme, { increments }).request(path, {
        headers: { host: 'missing.localhost:48730' },
      });

      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect(increments).toEqual([]);
    },
  );

  it.each(['/link', '/link/', '/link/missing?edition=print', '/LINK/Missing?edition=print'])(
    'sends the unknown short link %s to the workspace home without counting a hit',
    async (path) => {
      const increments: string[] = [];
      const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];

      const response = await redirectApp(acme, { increments, hitClaims }).request(path, {
        headers: { host: 'acme.localhost:48730' },
      });

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/');
      expect(increments).toEqual([]);
      expect(hitClaims).toEqual([]);
    },
  );

  it.each(['/course/python', '/link/missing.js?edition=print', '/LINK/missing.js?edition=print', '/link-other/missing'])(
    'leaves an unmatched path %s unchanged without counting a hit',
    async (path) => {
      const increments: string[] = [];
      const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];

      const response = await redirectApp(acme, { increments, hitClaims }).request(path, {
        headers: { host: 'acme.localhost:48730' },
      });

      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect(increments).toEqual([]);
      expect(hitClaims).toEqual([]);
    },
  );

  it('counts 61 matched requests from one address', async () => {
    const increments: string[] = [];
    const app = redirectApp(acme, { increments });

    const responses = await Promise.all(Array.from({ length: 61 }, () => app.request(
      '/printed/guide',
      { headers: { host: 'acme.localhost:48730', 'x-forwarded-for': '203.0.113.42' } },
    )));

    expect(responses.every((response) => response.status === 302)).toBe(true);
    expect(increments).toHaveLength(61);
  });

  it('still redirects without incrementing when the per-redirect hit bucket is exhausted', async () => {
    const increments: string[] = [];
    const hitClaims: Array<{ scope: string; key: string; limit: number }> = [];
    const app = redirectApp(acme, {
      increments,
      hitLimit: 2,
      hitClaims,
    });
    const first = await app.request('/printed/guide', {
      headers: { host: 'acme.localhost:48730', 'x-forwarded-for': '203.0.113.42' },
    });
    const second = await app.request('/printed/guide', {
      headers: { host: 'acme.localhost:48730', 'x-forwarded-for': '203.0.113.42' },
    });
    const third = await app.request('/printed/guide', {
      headers: { host: 'acme.localhost:48730' },
    });

    expect([first.status, second.status, third.status]).toEqual([302, 302, 302]);
    expect(third.headers.get('location')).toBe(`${lessonPagePath}#installation-notes`);
    expect(increments).toEqual(['redirect-printed-guide', 'redirect-printed-guide']);
    expect(hitClaims).toEqual(Array.from({ length: 3 }, () => ({
      scope: 'redirect-hit',
      key: 't-acme:redirect-printed-guide',
      limit: 2,
    })));
  });

  it('warns and still redirects when the hit increment fails', async () => {
    const warnings: string[] = [];
    const response = await redirectApp(acme, { warnings, failIncrement: true }).request(
      '/printed/guide',
      { headers: { host: 'acme.localhost:48730' } },
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${lessonPagePath}#installation-notes`);
    expect(warnings).toEqual([
      '[tenant-redirect] hit increment failed for t-acme/redirect-printed-guide',
    ]);
  });

  it('does not count a HEAD request', async () => {
    const increments: string[] = [];

    const response = await redirectApp(acme, { increments }).request('/printed/guide', {
      method: 'HEAD',
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${lessonPagePath}#installation-notes`);
    expect(increments).toEqual([]);
  });

  it.each([
    ['an unconfigured path', '/course/python', acme],
    ['a path configured for another workspace', '/course/javascript', globex],
  ])('leaves %s to the web app', async (_case, path, owner) => {
    const response = await redirectApp(owner).request(path, {
      headers: { host: 'acme.localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });

  it('leaves the platform host alone', async () => {
    const response = await redirectGet('/course/javascript', 'start.localhost');

    expect(response.status).toBe(404);
    expect(response.headers.get('location')).toBeNull();
  });

  it.each(['/login', '/register', '/reset-password'])(
    'claims no server route for %s, leaving the path to the web app',
    async (path) => {
      const response = await redirectGet(path);

      expect(response.status).toBe(404);
      expect(response.headers.get('location')).toBeNull();
      expect(redirectApp().routes.some((route) => route.path === path)).toBe(false);
    },
  );
});

describe('public surface map route', () => {
  const surfaceDomains = [
    tenantDomainFixture({ id: 'd-main', tenantId: acme.id, domain: 'example.net', verified: true }),
    tenantDomainFixture({ id: 'd-alias', tenantId: acme.id, domain: 'alias.example.net', verified: true }),
    tenantDomainFixture({ id: 'd-shop', tenantId: acme.id, domain: 'shop.example.net', verified: true }),
    tenantDomainFixture({ id: 'd-pending', tenantId: acme.id, domain: 'pending.example.net' }),
    tenantDomainFixture({ id: 'd-globex', tenantId: globex.id, domain: 'globex.example.test', verified: true }),
  ];
  const surfaceApp = () => buildApp(deps({
    domains: surfaceDomains,
    surfaceAssignments: [
      { tenantId: acme.id, role: 'main', domainId: 'd-main' },
      { tenantId: acme.id, role: 'storefront', domainId: 'd-shop' },
      { tenantId: acme.id, role: 'checkout', domainId: 'd-shop' },
      { tenantId: acme.id, role: 'member', domainId: 'd-pending' },
    ],
  }));
  const read = async (app: ReturnType<typeof buildApp>, host: string) => {
    const response = await app.request(API_PATHS.publicSurfaces, { headers: { host } });
    return { response, body: await response.json() };
  };
  const accountOrigins = {
    studio: 'https://example.net',
    member: 'https://example.net',
    storefront: 'https://shop.example.net',
    checkout: 'https://shop.example.net',
  };

  it.each([
    { host: 'shop.example.net', surfaces: ['storefront', 'checkout'], origins: { member: accountOrigins.member, storefront: accountOrigins.storefront, checkout: accountOrigins.checkout } },
    { host: 'example.net', surfaces: ['studio', 'member'], origins: accountOrigins },
    { host: 'alias.example.net', surfaces: ['studio', 'member'], origins: accountOrigins },
    { host: 'acme.localhost:48730', surfaces: ['studio', 'member'], origins: accountOrigins },
  ])('answers $host with its surfaces and the resolved origins, cacheable per host', async ({ host, surfaces, origins }) => {
    const { response, body } = await read(surfaceApp(), host);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=30');
    expect(response.headers.get('vary')).toBe(`Host, ${TENANT_HEADER}`);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(body).toEqual({ ok: true, data: { surfaces, origins } });
    expect(JSON.stringify(body)).not.toMatch(/d-main|d-shop|pending\.example\.net|globex|verified/u);
  });

  it('answers a workspace without assignments from its platform address on every surface', async () => {
    const { body } = await read(buildApp(deps()), 'globex.localhost:48730');
    const origin = 'http://globex.localhost:48730';

    expect(body).toEqual({
      ok: true,
      data: {
        surfaces: ['studio', 'member', 'storefront', 'checkout'],
        origins: { studio: origin, member: origin, storefront: origin, checkout: origin },
      },
    });
  });

  it('answers each workspace with only its own domains', async () => {
    const { body } = await read(surfaceApp(), 'globex.example.test');

    expect(body).toMatchObject({ ok: true, data: { surfaces: ['studio', 'member', 'storefront', 'checkout'] } });
    expect(JSON.stringify(body)).not.toContain('example.net');
  });

  it.each(['missing.localhost:48730', 'pending.example.net', 'unknown.example.org'])(
    'answers the unknown host %s with an uncached tenant_not_found envelope',
    async (host) => {
      const { response, body } = await read(surfaceApp(), host);

      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(body).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
    },
  );

  it('answers the sole workspace in single-tenant mode from the instance address', async () => {
    const { response, body } = await read(buildApp(deps({ tenants: [acme], singleTenantMode: true })), 'localhost:48730');
    const origin = 'http://localhost:48730';

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      data: {
        surfaces: ['studio', 'member', 'storefront', 'checkout'],
        origins: { studio: origin, member: origin, storefront: origin, checkout: origin },
      },
    });
  });
});

describe('API host classes across the hosts of a workspace', () => {
  const hostDomain = (id: string, domain: string) => tenantDomainFixture({ id, tenantId: acme.id, domain, verified: true });
  const hostDomains = [
    hostDomain('h-main', 'example.net'),
    hostDomain('h-alias', 'alias.example.net'),
    hostDomain('h-studio', 'studio.example.net'),
    hostDomain('h-member', 'learn.example.net'),
    hostDomain('h-shop', 'shop.example.net'),
    hostDomain('h-pay', 'pay.example.net'),
  ];
  const overrides: Array<SurfaceAssignment & { tenantId: string }> = [
    { tenantId: acme.id, role: 'main', domainId: 'h-main' },
    { tenantId: acme.id, role: 'studio', domainId: 'h-studio' },
    { tenantId: acme.id, role: 'member', domainId: 'h-member' },
    { tenantId: acme.id, role: 'storefront', domainId: 'h-shop' },
    { tenantId: acme.id, role: 'checkout', domainId: 'h-pay' },
  ];
  const hosts = {
    platformHost: 'start.localhost',
    platformSubdomain: 'acme.localhost:48730',
    main: 'example.net',
    alias: 'alias.example.net',
    studio: 'studio.example.net',
    member: 'learn.example.net',
    storefront: 'shop.example.net',
    checkout: 'pay.example.net',
  } as const;
  type HostKey = keyof typeof hosts;
  const routes = {
    any: { method: 'GET', path: API_PATHS.publicSurfaces },
    checkout: { method: 'POST', path: API_PATHS.directSalesLinkCheckout.replace(':slug', 'spring'), body: { attribution: {} } },
    account: { method: 'GET', path: API_PATHS.me },
    platform: { method: 'POST', path: API_PATHS.stripeWebhook.replace(':tenantId', acme.id), body: {} },
    auth: { method: 'GET', path: BETTER_AUTH_SESSION_PATH },
    optionalSession: { method: 'POST', path: API_PATHS.checkoutSession, body: {} },
  } as const;
  type RouteKey = keyof typeof routes;
  const sessionCookie = 'together.session_token=signed';
  const publicHosts: ReadonlySet<HostKey> = new Set(['main', 'alias', 'storefront', 'checkout']);
  const checkoutHosts: ReadonlySet<HostKey> = new Set(['platformHost', 'platformSubdomain', 'checkout']);
  const answers = (assigned: boolean, host: HostKey, route: RouteKey): boolean => {
    if (!assigned) return true;
    if (route === 'account' || route === 'auth') return !publicHosts.has(host);
    if (route === 'checkout') return checkoutHosts.has(host);
    return true;
  };
  const build = (assigned: boolean) => {
    const cookies: Array<string | null> = [];
    const base = deps({
      domains: hostDomains,
      surfaceAssignments: assigned ? overrides : [],
      getAuthenticatedUser: async (headers) => {
        cookies.push(headers.get('cookie'));
        return headers.get('cookie') === sessionCookie
          ? { sessionId: 'session-1', userId: 'user-1', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null }
          : null;
      },
    });
    base.auth = { ...base.auth, handler: async () => Response.json({ session: 'signed' }, { headers: { 'set-cookie': `${sessionCookie}; Path=/` } }) };
    return { app: buildApp(base), cookies };
  };
  const send = (app: ReturnType<typeof buildApp>, host: string, method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      headers: {
        host,
        cookie: sessionCookie,
        origin: `${host.includes('localhost') ? 'http' : 'https'}://${host}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const hostKeys: HostKey[] = ['platformHost', 'platformSubdomain', 'main', 'alias', 'studio', 'member', 'storefront', 'checkout'];
  const routeKeys: RouteKey[] = ['any', 'checkout', 'account', 'platform', 'auth', 'optionalSession'];

  it.each(hostKeys.flatMap((hostKey) => [false, true].map((assigned) => ({ hostKey, assigned }))))(
    'answers on the $hostKey host (assignments: $assigned) by route class',
    async ({ hostKey, assigned }) => {
      const host = hosts[hostKey];
      const { app, cookies } = build(assigned);
      const isPublic = assigned && publicHosts.has(hostKey);
      for (const routeKey of routeKeys) {
        const route = routes[routeKey];
        const body = 'body' in route ? route.body : undefined;
        const response = await send(app, host, route.method, route.path, body);
        const unknown = await send(app, host, route.method, '/api/zz-unregistered', body);
        const answer = await response.text();
        const unknownAnswer = await unknown.text();
        if (answers(assigned, hostKey, routeKey)) {
          expect({ route: routeKey, answer }).not.toEqual({ route: routeKey, answer: unknownAnswer });
        } else {
          expect({ route: routeKey, status: response.status, answer }).toEqual({ route: routeKey, status: 404, answer: unknownAnswer });
        }
        if (isPublic) expect({ route: routeKey, cookie: response.headers.get('set-cookie') }).toEqual({ route: routeKey, cookie: null });
      }
      if (isPublic) expect(cookies.every((cookie) => cookie === null)).toBe(true);
      else expect(cookies).toContain(sessionCookie);
    },
  );

  it('keeps platform sign-in clients behind the provider boundary and workspace activation on account hosts', async () => {
    const app = buildApp(deps({ domains: hostDomains, surfaceAssignments: overrides, authenticated: true, oidcProvider: 'enabled' }));
    expect(activationRoutes).toHaveLength(6);
    for (const route of activationRoutes) {
      const path = route.path.replace(':id', 'client-1');
      const body = route.method === 'POST' ? {} : undefined;
      if (path.startsWith('/api/platform/sign-in-clients/')) {
        for (const hostKey of hostKeys) {
          const response = await send(app, hosts[hostKey], route.method, path, body);
          expect(response.status, `${hostKey}: ${route.path}`).toBe(404);
          expect(await response.json()).toEqual(dormantActivationError);
        }
        continue;
      }
      const unknownAnswer = await (await send(app, hosts.storefront, route.method, '/api/zz-unregistered', body)).text();
      for (const hostKey of ['studio', 'member', 'platformHost'] as const) {
        const response = await send(app, hosts[hostKey], route.method, path, body);
        expect({ route: route.path, hostKey, answer: await response.text() }).not.toEqual({ route: route.path, hostKey, answer: unknownAnswer });
      }
      for (const hostKey of ['main', 'storefront', 'checkout'] as const) {
        const response = await send(app, hosts[hostKey], route.method, path, body);
        expect({ route: route.path, hostKey, status: response.status, answer: await response.text() })
          .toEqual({ route: route.path, hostKey, status: 404, answer: unknownAnswer });
      }
    }
  });

  it('answers the liveness probe without waiting on a domain lookup that an account route still waits on', async () => {
    const base = deps({ domains: hostDomains, surfaceAssignments: overrides, authenticated: true });
    const findAnyByDomain = vi.fn(() => new Promise<TenantDomain | null>(() => {}));
    const app = buildApp({ ...base, tenantDomains: { ...base.tenantDomains, findAnyByDomain } });
    const pending = Symbol('pending');
    const settled = (response: Response | Promise<Response>) =>
      Promise.race([response, new Promise<typeof pending>((resolve) => { setTimeout(() => resolve(pending), 200); })]);

    const live = await settled(app.request(API_PATHS.healthLive, { headers: { host: hosts.storefront } }));
    expect(live === pending ? pending : live.status).toBe(200);
    expect(findAnyByDomain).not.toHaveBeenCalled();

    expect(await settled(app.request(API_PATHS.me, { headers: { host: hosts.studio, cookie: sessionCookie } }))).toBe(pending);
    expect(findAnyByDomain).toHaveBeenCalledWith(hosts.studio);
  });

  it('lets the public rate limiter answer an account route on a public host before the host class guard', async () => {
    const magicLink = (rateLimitBuckets?: AppDeps['rateLimitBuckets']) => {
      const base = deps({ domains: hostDomains, surfaceAssignments: overrides, ...(rateLimitBuckets === undefined ? {} : { rateLimitBuckets }) });
      const handler = vi.fn(base.auth.handler);
      const app = buildApp({ ...base, auth: { ...base.auth, handler } });
      return { handler, request: () => send(app, hosts.storefront, 'POST', BETTER_AUTH_MAGIC_LINK_PATH, { email: 'buyer@example.test' }) };
    };

    const refused = magicLink({ claim: async () => false, purgeExpired: async () => 0 });
    expect((await refused.request()).status).toBe(429);
    expect(refused.handler).not.toHaveBeenCalled();

    const admitted = magicLink();
    expect((await admitted.request()).status).toBe(404);
    expect(admitted.handler).not.toHaveBeenCalled();
  });
});

describe('single-tenant mode', () => {
  const singleTenantApp = (tenant: Tenant) => {
    const base = deps({ tenants: [tenant], authenticated: true });
    return buildApp({
      ...base,
      singleTenantMode: true,
      authPort: {
        ...base.authPort,
        getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'owner@acme.test', name: 'Owner', emailVerified: true, image: null }),
      },
      tenantAccess: {
        ...base.tenantAccess,
        findStaffGrant: async () => ({ tenant, staffRole: 'owner', source: 'direct' }),
      },
    });
  };

  it('serves the panel on the bare base host when no base domain is configured', async () => {
    const response = await singleTenantApp(acme).request(API_PATHS.products, {
      headers: { host: 'localhost:48730' },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { products: [{ id: 'acme-published' }, { id: 'acme-draft' }] },
    });
  });

  it('refuses a suspended sole tenant', async () => {
    const response = await singleTenantApp({ ...acme, status: 'suspended' }).request(API_PATHS.products, {
      headers: { host: 'localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });
});

describe('public checkout session-status route', () => {
  const order: Order = {
    id: 'order-status', tenantId: acme.id, memberId: 'member-status', productId: 'acme-published',
    priceId: null, kind: 'one_time', status: 'paid', mode: 'live', amountCents: 1000,
    currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'cs_live_paid123' },
    couponId: null, discountCents: 0, createdAt: '2026-10-01T12:00:00.000Z',
  };
  const statusApp = (rows: Order[] = [order], analyticsTagId: string | null = null, analyticsMetaPixelId: string | null = null) => {
    const base = deps();
    const findOrderByProviderObjectIds = vi.fn<AppDeps['paymentRefunds']['findOrderByProviderObjectIds']>(
      async (tenantId, ids, mode) => rows.find((row) => row.tenantId === tenantId
        && row.mode === mode && row.providerObjectIds.checkoutSession === ids.checkoutSession) ?? null,
    );
    return {
      app: buildApp({ ...base,
        tenants: { ...base.tenants, findSettings: async (tenantId) => {
          const settings = await base.tenants.findSettings(tenantId);
          return settings === null ? null : { ...settings, analyticsTagId, analyticsMetaPixelId };
        } },
        paymentRefunds: { ...base.paymentRefunds, findOrderByProviderObjectIds },
      }),
      findOrderByProviderObjectIds,
    };
  };
  const path = (sessionId: string) => `${API_PATHS.publicCheckoutSessionStatus}?${new URLSearchParams({ session_id: sessionId })}`;

  it.each(['paid', 'partially_refunded', 'refunded'] as const)('reports a %s order without buyer or order details', async (status) => {
    const { app, findOrderByProviderObjectIds } = statusApp([{ ...order, status }]);
    const response = await app.request(path('cs_live_paid123'), { headers: { host: 'acme.localhost:48730' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, data: { status: 'paid' } });
    expect(findOrderByProviderObjectIds).toHaveBeenCalledExactlyOnceWith(acme.id, { checkoutSession: 'cs_live_paid123' }, 'live');
  });

  it.each([
    ['GA4', 'G-ABC123', null],
    ['Meta', null, '12345678'],
    ['both libraries', 'G-ABC123', '12345678'],
  ])('exposes only purchase analytics when the paid tenant has configured %s', async (_label, tagId, metaPixelId) => {
    const { app } = statusApp([{ ...order, amountCents: 9900, lines: [{
      productId: 'product-analytics', name: 'Analytics product', productType: 'digital_download',
      grossCents: 9900, netCents: 9900, vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null,
    }] }], tagId, metaPixelId);
    const response = await app.request(path('cs_live_paid123'), { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, data: { status: 'paid', analytics: {
      transactionId: 'order-status', value: 99, currency: 'PLN', offerSlug: null, fbclid: null, attributionAt: null,
      items: [{ itemId: 'product-analytics', itemName: 'Analytics product', price: 99 }],
    } } });
  });

  it.each([
    ['GA4', 'G-ABC123', null],
    ['Meta', null, '12345678'],
  ])('keeps %s-configured pending and unknown session bodies identical', async (_label, tagId, metaPixelId) => {
    const { app } = statusApp([{ ...order, status: 'pending' }], tagId, metaPixelId);
    for (const sessionId of ['cs_live_paid123', 'cs_live_unknown']) {
      const response = await app.request(path(sessionId), { headers: { [TENANT_HEADER]: 'acme' } });
      expect(await response.json()).toEqual({ ok: true, data: { status: 'pending' } });
    }
  });

  it.each(['one_time', 'subscription'] as const)('adds metadata only when requested for a %s payment', async (kind) => {
    const { app } = statusApp([{ ...order, kind: kind === 'subscription' ? 'recurring' : 'one_time' }]);
    const legacy = await app.request(path('cs_live_paid123'), { headers: { [TENANT_HEADER]: 'acme' } });
    expect(await legacy.json()).toEqual({ ok: true, data: { status: 'paid' } });
    const current = await app.request(`${path('cs_live_paid123')}&statusVersion=2`, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(await current.json()).toEqual({ ok: true, data: { status: 'paid', mode: 'live', purchaseKind: kind } });
  });

  it.each(['3&statusVersion=2', '2&statusVersion=3', '2&statusVersion=2'])('rejects repeated checkout status versions %s before reading orders', async (versions) => {
    const { app, findOrderByProviderObjectIds } = statusApp();
    const response = await app.request(`${path('cs_live_paid123')}&statusVersion=${versions}`, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(findOrderByProviderObjectIds).not.toHaveBeenCalled();
  });
  it.each(['2', '3', '1000'])('serves checkout metadata to a paired-version client requesting %s', async (version) => {
    const { app } = statusApp();
    const response = await app.request(`${path('cs_live_paid123')}&statusVersion=${version}`, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
  });
  it.each(['', '1', '2.5', '-2', '1001', 'Infinity', '2e0', '02', 'abc'])('rejects nonsensical checkout status version %s', async (version) => {
    const { app } = statusApp();
    const response = await app.request(`${path('cs_live_paid123')}&statusVersion=${version}`, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(400);
  });

  it('uses the tenant header and test-session mode', async () => {
    const sessionId = 'cs_test_paid123';
    const { app, findOrderByProviderObjectIds } = statusApp([
      { ...order, mode: 'test', providerObjectIds: { checkoutSession: sessionId } },
    ]);
    const response = await app.request(`${path(sessionId)}&statusVersion=2`, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(await response.json()).toEqual({ ok: true, data: { status: 'paid', mode: 'test', purchaseKind: 'one_time' } });
    expect(findOrderByProviderObjectIds).toHaveBeenCalledExactlyOnceWith(acme.id, { checkoutSession: sessionId }, 'test');
  });

  it('ends the staff test session once a test payment is confirmed and leaves it while pending or live', async () => {
    const testSession = 'cs_test_paid123';
    const { app } = statusApp([
      { ...order, mode: 'test', providerObjectIds: { checkoutSession: testSession } },
      { ...order, id: 'order-pending', status: 'pending', mode: 'test', providerObjectIds: { checkoutSession: 'cs_test_pending1' } },
    ]);
    const request = (sessionId: string) => app.request(path(sessionId), { headers: { [TENANT_HEADER]: 'acme', cookie: 'together_stripe_test=flag' } });
    expect((await request(testSession)).headers.get('set-cookie')).toMatch(/^together_stripe_test=; .*Max-Age=0/);
    expect((await request('cs_test_pending1')).headers.get('set-cookie')).toBeNull();
    expect((await request('cs_live_paid123')).headers.get('set-cookie')).toBeNull();
    expect((await app.request(path(testSession), { headers: { [TENANT_HEADER]: 'acme' } })).headers.get('set-cookie')).toBeNull();
  });

  it.each([
    ['pending order', { ...order, status: 'pending' }],
    ['foreign tenant', { ...order, tenantId: globex.id }],
    ['wrong mode', { ...order, mode: 'test' }],
  ] as const)('returns the identical body for an unknown session and a %s', async (_case, row) => {
    const { app } = statusApp([row]);
    const request = (sessionId: string) => app.request(path(sessionId), { headers: { [TENANT_HEADER]: 'acme' } });
    const unknown = await request('cs_live_unknown');
    const unresolved = await request('cs_live_paid123');
    expect(unknown.status).toBe(200);
    expect(unresolved.status).toBe(200);
    expect(unknown.headers.get('cache-control')).toBe('no-store');
    expect(unresolved.headers.get('cache-control')).toBe('no-store');
    const unknownBody = await unknown.text();
    expect(await unresolved.text()).toBe(unknownBody);
    expect(JSON.parse(unknownBody)).toEqual({ ok: true, data: { status: 'pending' } });
  });

  it.each(['', 'cs_live_', 'cs_test_', 'cs_invalid_abc', 'cs_live_abc-def', `cs_live_${'a'.repeat(201)}`])(
    'rejects a malformed session id with 400: %s', async (sessionId) => {
      const { app, findOrderByProviderObjectIds } = statusApp();
      const response = await app.request(path(sessionId), { headers: { [TENANT_HEADER]: 'acme' } });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(findOrderByProviderObjectIds).not.toHaveBeenCalled();
    },
  );

  it('keeps polling available when checkout-write buckets are exhausted', async () => {
    const claims: Parameters<AppDeps['rateLimitBuckets']['claim']>[0][] = [];
    const base = deps({
      rateLimitBuckets: {
        claim: async (input) => { claims.push(input); return input.scope === 'checkout-status:ip'; },
        purgeExpired: async () => 0,
      },
    });
    base.publicRateLimitPolicies = selectPublicRateLimitPolicies({ NODE_ENV: 'production' });
    const response = await buildApp(base).request(path('cs_live_unknown'), {
      headers: { [TENANT_HEADER]: 'acme' },
    });
    expect(response.status).toBe(200);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ scope: 'checkout-status:ip', key: 'unattributed', limit: 600 });
    const claim = claims[0];
    expect(claim).toBeDefined();
    if (claim === undefined) throw new Error('Missing checkout status rate-limit claim');
    expect(Date.parse(claim.expiresAt) - Date.parse(claim.windowStartedAt)).toBe(300_000);
  });

  it('uses its dedicated polling bucket and returns Retry-After when exhausted', async () => {
    const claims: Parameters<AppDeps['rateLimitBuckets']['claim']>[0][] = [];
    const app = buildApp(deps({
      rateLimitBuckets: {
        claim: async (input) => { claims.push(input); return false; },
        purgeExpired: async () => 0,
      },
    }));
    const response = await app.request(path('cs_live_paid123'), { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
    expect(claims.map((claim) => claim.scope)).toEqual(['checkout-status:ip']);
  });

  it('rejects a missing session id with 400', async () => {
    const { app, findOrderByProviderObjectIds } = statusApp();
    const response = await app.request(API_PATHS.publicCheckoutSessionStatus, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(findOrderByProviderObjectIds).not.toHaveBeenCalled();
  });
});

describe('public payment-config route', () => {
  it('returns null analytics and an empty return-origin list when unconfigured', async () => {
    const response = await buildApp(deps()).request(API_PATHS.publicPaymentConfig, {
      headers: { [TENANT_HEADER]: 'acme' },
    });
    expect(await response.json()).toMatchObject({ ok: true, data: { analytics: null, checkoutReturnOrigins: [] } });
  });

  it('returns the workspace checkout return origins through the public payment config', async () => {
    const checkoutReturnOrigins = ['https://shop.example.test', 'https://store.example.test:8443'];
    const base = deps();
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, checkoutReturnOrigins };
    } } });
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { checkoutReturnOrigins } });
  });

  it('adds the external storefront address to the accepted return origins without listing it', async () => {
    const base = deps();
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : {
        ...settings, checkoutReturnOrigins: ['https://shop.example.test'], storefront: { mode: 'external', externalOrigin: 'https://site.example.test' },
      };
    } } });
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { checkoutReturnOrigins: ['https://shop.example.test', 'https://site.example.test'] } });
  });

  it('publishes no external address still stored on a workspace on the built-in storefront', async () => {
    const base = deps();
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : {
        ...settings, checkoutReturnOrigins: ['https://shop.example.test'], storefront: { mode: 'builtin', externalOrigin: 'https://site.example.test' },
      };
    } } });
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { checkoutReturnOrigins: ['https://shop.example.test'] } });
  });

  it.each([
    ['GA4', 'G-ABC123', null],
    ['Meta', null, '12345678'],
    ['both libraries', 'G-ABC123', '12345678'],
  ])('exposes the public analytics settings and cookie scope for %s on a tenant host', async (_label, tagId, metaPixelId) => {
    const base = deps();
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, analyticsTagId: tagId, analyticsMetaPixelId: metaPixelId,
        analyticsConsentCookieName: 'consent', analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: false };
    } } });
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(await response.json()).toEqual({ ok: true, data: {
      stripeConfigured: false, simulatedPaymentsEnabled: false,
      canTest: false, testBuyerEmail: null, testConfigured: false, testEnabled: false,
      analytics: { cookieScope: 'host', tagId, metaPixelId, consentCookieName: 'consent', consentCookieValue: 'analytics:true', loadWithoutConsent: false },
      checkoutReturnOrigins: [], shippingRates: [], inpostGeowidgetToken: null, inpostGeowidgetWithheld: false,
    } });
  });

  it.each([API_PATHS.publicPaymentConfig, API_PATHS.publicOffer])('exposes active shipping rates and the map token at %s', async (path) => {
    const base = deps();
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, inpostGeowidgetToken: 'public-map-token', shippingRates: [
        { id: 'locker', label: 'Parcel locker', amountCents: 1499, freeFromCents: 9900, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true, deliveryEstimateDays: { min: 1, max: 2 } },
        { id: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: false },
      ] };
    } } });
    const response = await app.request(path, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(await response.json()).toMatchObject({ ok: true, data: {
      inpostGeowidgetToken: 'public-map-token',
      shippingRates: [{ id: 'locker', label: 'Parcel locker', amountCents: 1499, freeFromCents: 9900, carrier: 'inpost', pickupPoint: 'inpost_locker', deliveryEstimateDays: { min: 1, max: 2 } }],
    } });
  });

  const furgonetkaMapApp = (role: 'member' | 'owner', base: AppDeps) => {
    const map = vi.fn<(tenantId: string, origin: string) => Promise<{ apiKey: string }>>(async () => ({ apiKey: 'example-map-key' }));
    const app = scopedApp(role, { overrides: {
      appBaseUrl: 'https://app.example.test', tenantDomains: base.tenantDomains,
      surfaceOrigins: { ...base.surfaceOrigins, appBaseUrl: 'https://app.example.test' },
      tenantSecrets: { ...base.tenantSecrets, findByKey: async (tenantId, key) => ({ tenantId, key, id: key, ciphertext: 'fixture', authTag: 'tag', iv: 'iv', maskedPreview: 'masked', updatedAt: '2026-11-05T12:00:00Z' }) },
      tenants: { ...base.tenants, findSettings: async (tenantId) => {
        const settings = await base.tenants.findSettings(tenantId);
        return settings === null ? null : { ...settings, shippingRates: [
          { id: 'dpd', label: 'DPD pickup', carrier: 'furgonetka', pickupPoint: 'furgonetka_point', active: true, amountCents: 1379, vatRatePercent: 23,
            furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine', services: { production: { companyId: 41, serviceId: 42 } } } },
        ] };
      } },
      furgonetkaCheckout: { company: async () => 41, service: async () => ok(undefined), lookup: async () => ({ kind: 'not_found' }), map },
    } });
    return { app, map };
  };

  it.each(SURFACE_SCENARIOS)('offers the Furgonetka map only on the checkout surface with $name', async (scenario) => {
    const { app, map } = furgonetkaMapApp('member', deps({ surfaces: scenario }));
    const checkout = `https://${scenario.host('checkout', 'acme.app.example.test')}`;
    const offered = async (surface: SurfaceKey) => {
      const host = scenario.host(surface, 'acme.app.example.test');
      const packet: unknown = await (await app.request(API_PATHS.publicPaymentConfig, { headers: { host, [TENANT_HEADER]: 'acme', cookie: 'session=fixture' } })).json();
      return z.object({ data: z.object({ furgonetkaMap: z.unknown().optional() }) }).parse(packet).data.furgonetkaMap !== undefined;
    };
    const servesCheckout = scenario !== NO_CUSTOM_DOMAIN;
    expect(await offered('checkout')).toBe(servesCheckout);
    expect(await offered('member')).toBe(servesCheckout && scenario.host('member', '') === scenario.host('checkout', ''));
    expect(map.mock.calls.every(([, origin]) => origin === checkout)).toBe(true);
  });

  it.each([
    ['member', 'checkout.example.test', true], ['owner', 'checkout.example.test', false], ['member', 'another.example.test', false],
  ] as const)('only offers the Furgonetka map to buyers on its registered production host: %s %s', async (role, host, allowed) => {
    const { app, map } = furgonetkaMapApp(role, deps({ domains: [tenantDomainFixture({ id: 'checkout-origin', tenantId: acme.id, domain: 'checkout.example.test', kind: 'custom', verified: true })] }));
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { host, [TENANT_HEADER]: 'acme', cookie: 'session=fixture' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const packet: unknown = await response.json();
    expect(packet).toMatchObject({ ok: true, data: { shippingRates: [expect.objectContaining({ furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' } })] } });
    expect(packet).not.toHaveProperty('data.shippingRates.0.furgonetka.services');
    if (allowed) {
      expect(map).toHaveBeenCalledExactlyOnceWith(acme.id, 'https://checkout.example.test');
      expect(packet).toHaveProperty('data.furgonetkaMap.apiKey', 'example-map-key');
    } else {
      expect(map).not.toHaveBeenCalled();
      expect(packet).not.toHaveProperty('data.furgonetkaMap');
    }
  });

  it.each([
    { host: 'checkout.example.test', kind: 'custom', verified: true, cookieScope: 'parent' },
    { host: 'CHECKOUT.EXAMPLE.TEST.:48730', domain: 'checkout.example.test', kind: 'custom', verified: true, cookieScope: 'parent' },
    { host: 'acme.localhost', kind: 'subdomain', verified: true, cookieScope: 'host' },
    { host: 'localhost', kind: 'custom', verified: true, cookieScope: 'host' },
    { host: 'acme.localhost', kind: 'custom', verified: true, cookieScope: 'host' },
    { host: 'other.example.test', kind: null, verified: false, cookieScope: 'host' },
  ] as const)('uses $cookieScope cookies on $host ($kind, verified: $verified)', async ({ host, kind, verified, cookieScope, ...input }) => {
    const base = deps({ domains: kind === null ? [] : [tenantDomainFixture({
      id: 'analytics-domain', tenantId: acme.id, domain: 'domain' in input ? input.domain : host, kind, verified,
    })] });
    const app = buildApp({ ...base, tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, analyticsTagId: 'G-ABC123' };
    } } });
    const response = await app.request(API_PATHS.publicPaymentConfig, { headers: { host, [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { analytics: { cookieScope } } });
  });

  it.each([false, true])('rejects a pending manual custom host before public config resolution (single workspace: %s)', async (singleTenantMode) => {
    const host = 'checkout.example.test';
    const base = deps({
      tenants: [acme],
      domains: [tenantDomainFixture({ id: 'analytics-domain', tenantId: acme.id, domain: host })],
    });
    const findSettings = vi.spyOn(base.tenants, 'findSettings');
    const app = buildApp({ ...base, singleTenantMode });
    const response = await app.request(API_PATHS.publicPaymentConfig, {
      headers: singleTenantMode ? { host } : { host, [TENANT_HEADER]: acme.slug },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
    expect(findSettings).not.toHaveBeenCalled();
  });

  it('exposes the simulated-payments flag for a resolved tenant', async () => {
    const response = await buildApp(deps()).request(API_PATHS.publicPaymentConfig, {
      headers: { [TENANT_HEADER]: 'acme' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { simulatedPaymentsEnabled: false } });
  });

  it('returns a 404 envelope for an unknown tenant', async () => {
    const response = await buildApp(deps()).request(API_PATHS.publicPaymentConfig, {
      headers: { [TENANT_HEADER]: 'nope' },
    });
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });
});

describe('public offer route', () => {
  it('returns only published products with public CORS and cache headers', async () => {
    const app = buildApp(deps());

    const response = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('vary')).toBe(`Host, ${TENANT_HEADER}`);
    expect(response.headers.get('etag')).toBe('W/"offer-t-acme-4"');
    expect(body).toMatchObject({
      ok: true,
      data: {
        tenant: { slug: 'acme', name: 'Acme' },
        contentVersion: 4,
        products: [{ id: 'acme-published', title: 'Acme Published' }],
      },
    });
    expect(JSON.stringify(body)).not.toContain('acme-draft');
    expect(JSON.stringify(body)).not.toContain('"published":');
  });

  it('round-trips ETag through If-None-Match as 304', async () => {
    const app = buildApp(deps());
    const first = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const etag = first.headers.get('etag') ?? '';

    const second = await requestPublicOffer(app, {
      host: 'acme.localhost:48730',
      'if-none-match': etag,
    });

    expect(second.status).toBe(304);
    expect(second.headers.get('etag')).toBe(etag);
    expect(second.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('revalidates the offer when a tracked product sells out and exposes the public stock without stored levels', async () => {
    const base = deps();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'acme-published', 1);
    base.stock = stock.repository;
    const app = buildApp(base);
    const first = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^W\/"offer-t-acme-4-[0-9a-f]{64}"$/u);
    expect(await first.json()).toMatchObject({ data: { products: [{ id: 'acme-published', stock: { tracked: true, soldOut: false, low: false, available: 1 }, maxQuantity: 1 }] } });
    expect((await requestPublicOffer(app, { host: 'acme.localhost:48730', 'if-none-match': etag })).status).toBe(304);
    await stock.repository.reserve(acme.id, { checkoutSnapshotId: 'snapshot-1', items: [{ productId: 'acme-published', quantity: 1 }], expiresAt: '2026-11-05T10:35:00.000Z', now: '2026-11-05T10:00:00.000Z' });
    const soldOut = await requestPublicOffer(app, { host: 'acme.localhost:48730', 'if-none-match': etag });
    expect(soldOut.status).toBe(200);
    expect(soldOut.headers.get('etag')).not.toBe(etag);
    const body = await soldOut.json();
    expect(body).toMatchObject({ data: { products: [{ id: 'acme-published', stock: { tracked: true, soldOut: true, available: 0 }, maxQuantity: 0 }] } });
    expect(JSON.stringify(body)).not.toContain('onHand');
  });

  it('revalidates the offer when only the available count of a tracked product changes', async () => {
    const base = deps();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'acme-published', 5);
    base.stock = stock.repository;
    const app = buildApp(base);
    const first = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const etag = first.headers.get('etag') ?? '';
    expect(await first.json()).toMatchObject({ data: { products: [{ id: 'acme-published', stock: { soldOut: false, low: false, available: 5 } }] } });
    await stock.repository.reserve(acme.id, { checkoutSnapshotId: 'snapshot-1', items: [{ productId: 'acme-published', quantity: 2 }], expiresAt: '2026-11-05T10:35:00.000Z', now: '2026-11-05T10:00:00.000Z' });
    const fewer = await requestPublicOffer(app, { host: 'acme.localhost:48730', 'if-none-match': etag });
    expect(fewer.status).toBe(200);
    expect(fewer.headers.get('etag')).not.toBe(etag);
    expect(await fewer.json()).toMatchObject({ data: { products: [{ id: 'acme-published', stock: { soldOut: false, low: false, available: 3 } }] } });
  });

  it.each([
    { published: false, salesChannel: 'any' },
    { published: true, salesChannel: 'sales_links_only' },
  ] as const)('keeps the offer ETag when only hidden stock changes (published: $published, salesChannel: $salesChannel)', async ({ published, salesChannel }) => {
    const base = deps({ products: [
      product({ id: 'acme-published', tenantId: acme.id, title: 'Acme Published', published: true }),
      { ...product({ id: 'acme-hidden', tenantId: acme.id, title: 'Acme Hidden', published }), salesChannel },
    ] });
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'acme-published', 5);
    stock.track(acme.id, 'acme-hidden', 5);
    base.stock = stock.repository;
    const app = buildApp(base);
    const first = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const etag = first.headers.get('etag') ?? '';
    expect(first.status).toBe(200);
    expect(etag).toMatch(/^W\/"offer-t-acme-4-[0-9a-f]{64}"$/u);
    expect(await first.json()).toMatchObject({ data: { products: [{ id: 'acme-published', stock: { available: 5 } }] } });
    await stock.repository.reserve(acme.id, { checkoutSnapshotId: 'snapshot-1', items: [{ productId: 'acme-hidden', quantity: 2 }], expiresAt: '2026-11-05T10:35:00.000Z', now: '2026-11-05T10:00:00.000Z' });
    const unchanged = await requestPublicOffer(app, { host: 'acme.localhost:48730', 'if-none-match': etag });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get('etag')).toBe(etag);
  });

  it('changes the offer ETag after adding a price to a published product', async () => {
    const base = deps();
    const prices: ProductPrice[] = [];
    let contentVersion = acme.contentVersion;
    const versionedTenant = (): Tenant => ({ ...acme, contentVersion });
    const app = scopedApp('owner', {
      overrides: {
        tenants: {
          ...base.tenants,
          findById: async (tenantId) => tenantId === acme.id ? versionedTenant() : null,
          findBySlug: async (slug) => slug === acme.slug ? versionedTenant() : null,
          findSole: async () => versionedTenant(),
        },
        products: {
          ...base.products,
          bumpContentVersion: async () => {
            contentVersion += 1;
          },
        },
        prices: {
          ...base.prices,
          listActiveByProducts: async (_tenantId, productIds) =>
            prices.filter((price) => price.active && productIds.includes(price.productId)),
          create: async (_tenantId, price) => {
            prices.push(price);
          },
        },
      },
    });
    const first = await requestPublicOffer(app, { host: 'acme.localhost:48730' });
    const staleEtag = first.headers.get('etag') ?? '';

    const write = await app.request(API_PATHS.productPricesCreate, {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', 'content-type': 'application/json' },
      body: JSON.stringify({ productId: 'acme-published', kind: 'one_time', amountCents: 2500 }),
    });
    const revalidated = await requestPublicOffer(app, {
      host: 'acme.localhost:48730',
      'if-none-match': staleEtag,
    });

    expect(write.status).toBe(200);
    expect(revalidated.status).toBe(200);
    expect(revalidated.headers.get('etag')).toBe('W/"offer-t-acme-5"');
  });

  it('selects the tenant from x-tenant on the base domain', async () => {
    const app = buildApp(deps());

    const response = await requestPublicOffer(app, {
      host: 'localhost:48730',
      [TENANT_HEADER]: 'globex',
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      data: {
        tenant: { slug: 'globex', name: 'Globex' },
        products: [{ id: 'globex-published' }],
      },
    });
  });

  it('returns a 404 envelope for an unknown tenant', async () => {
    const app = buildApp(deps());

    const response = await requestPublicOffer(app, { host: 'missing.localhost:48730' });
    const body: unknown = await response.json();

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('etag')).toBeNull();
    expect(body).toMatchObject({
      ok: false,
      error: { code: 'tenant_not_found' },
    });
  });

  it('handles OPTIONS before auth middleware', async () => {
    const app = buildApp(deps());

    const response = await app.request(API_PATHS.publicOffer, { method: 'OPTIONS' });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
  });
});

describe('free lesson preview route', () => {
  const lesson = (id: string, isPreview: boolean): CourseLesson => ({
    id,
    tenantId: acme.id,
    name: `Lesson ${id}`,
    isPreview,
    contents: [{ type: 'html', html: `<p>${id}</p>` }],
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  });

  const courseFor = (courseId: string, publiclyVisible: boolean): Course => ({
    id: courseId,
    tenantId: acme.id,
    name: `Course ${courseId}`,
    description: '',
    imageUrl: null,
    moduleOrder: [`module-${courseId}`],
    publiclyVisible,
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  });

  const moduleFor = (courseId: string, lessonId: string): CourseModule => ({
    id: `module-${courseId}`,
    tenantId: acme.id,
    courseIds: [courseId],
    title: `Module ${courseId}`,
    prefix: null,
    name: `Module ${courseId}`,
    chapters: [{
      id: `chapter-${courseId}`,
      name: `Chapter ${courseId}`,
      contents: [{ id: `content-${lessonId}`, name: `Lesson ${lessonId}`, lessonId }],
    }],
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  });

  const appWithCourse = (
    base: AppDeps,
    course: Course,
    lessonId: string,
  ) => buildApp({
    ...base,
    courses: { ...base.courses, list: async () => [course] },
    modules: { ...base.modules, list: async () => [moduleFor(course.id, lessonId)] },
  });

  it('serves only marked preview editions and applies the live lesson access check', async () => {
    const preview = lesson('edition-preview', true);
    const base = deps({ lessons: [preview], getAuthenticatedUser: async () => null });
    const stored = { id: 'edition-version', entityKind: 'course_lesson' as const, entityId: preview.id, schemaVersion: 3, payload: { ...preview, contents: [{ type: 'html', html: '<p>Earlier content</p>' }] }, createdAt: preview.createdAt, createdBy: null };
    const edition = { versionId: stored.id, number: '2', note: 'Updated examples', markedAt: preview.createdAt };
    const makeApp = (isPreview: boolean, version: EntityVersionRecord = stored) => appWithCourse({
      ...base,
      lessons: { ...base.lessons, findById: async () => ({ ...preview, isPreview }) },
      lessonEditions: { ...base.lessonEditions, list: async () => [{ ...edition, version }], find: async (_tenant, _lesson, number) => number === '2' ? version : null },
    }, courseFor('edition-course', true), preview.id);
    const headers = { [TENANT_HEADER]: acme.slug };
    const listPath = API_PATHS.studentLessonEditions.replace(':lessonId', preview.id);
    const editionPath = API_PATHS.studentLessonEdition.replace(':lessonId', preview.id);
    const listed = await makeApp(true).request(listPath, { headers });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ ok: true, data: { editions: [{
      number: edition.number, note: edition.note, markedAt: edition.markedAt, matchesLive: false,
    }], currentEdition: null } });
    const matching = await makeApp(true, { ...stored, payload: preview }).request(listPath, { headers });
    expect(await matching.json()).toMatchObject({ ok: true, data: { editions: [{ number: '2', matchesLive: true }], currentEdition: '2' } });
    const opened = await makeApp(true).request(editionPath.replace(':number', '2'), { headers });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ data: { authenticated: false, lesson: { id: preview.id, contents: [{ html: '<p>Earlier content</p>' }] } } });
    expect((await makeApp(true).request(editionPath.replace(':number', '3'), { headers })).status).toBe(404);
    expect((await makeApp(false).request(listPath, { headers })).status).toBe(401);
    expect((await makeApp(false).request(editionPath.replace(':number', '2'), { headers })).status).toBe(401);
  });

  it.each([false, true])('serves visitor previews with a shared session: %s', async (signedIn) => {
    const preview = lesson('preview', true);
    const paid = lesson('paid', false);
    const getAuthenticatedUser = vi.fn(async () => signedIn
      ? { sessionId: 'shared-session', userId: 'foreign-user', email: 'visitor@example.test', name: 'Visitor', emailVerified: true, image: null }
      : null);
    const app = appWithCourse(
      deps({ lessons: [preview, paid], getAuthenticatedUser }),
      courseFor('course-open', true),
      preview.id,
    );
    const request = (lessonId: string) => app.request(
      API_PATHS.studentLesson.replace(':lessonId', lessonId),
      { headers: { [TENANT_HEADER]: acme.slug } },
    );

    const previewResponse = await request(preview.id);
    expect(previewResponse.status).toBe(200);
    expect(await previewResponse.json()).toMatchObject({
      ok: true,
      data: { lesson: { id: preview.id, isPreview: true }, authenticated: false },
    });

    const paidResponse = await request(paid.id);
    expect(paidResponse.status).toBe(401);
    expect(await paidResponse.json()).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(getAuthenticatedUser).toHaveBeenCalledTimes(2);

    const nextResponse = await buildApp(deps({ authenticated: true })).request(API_PATHS.studentLessonNext, {
      headers: { [TENANT_HEADER]: acme.slug },
    });
    expect(nextResponse.status).toBe(401);
    expect(await nextResponse.json()).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(nextResponse.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('returns 403 for an authenticated member without a lesson entitlement', async () => {
    const paid = lesson('paid', false);
    const course: Course = {
      id: 'course-paid',
      tenantId: acme.id,
      name: 'Paid course',
      description: '',
      imageUrl: null,
      moduleOrder: ['module-paid'],
      publiclyVisible: false,
      legacyId: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const courseModule: CourseModule = {
      id: 'module-paid',
      tenantId: acme.id,
      courseIds: [course.id],
      title: 'Paid module',
      prefix: null,
      name: 'Paid module',
      chapters: [{
        id: 'chapter-paid',
        name: 'Paid chapter',
        contents: [{ id: 'content-paid', name: paid.name, lessonId: paid.id }],
      }],
      legacyId: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const base = deps({ lessons: [paid] });
    const app = scopedApp('member', {
      overrides: {
        lessons: base.lessons,
        courses: { ...base.courses, list: async () => [course] },
        modules: { ...base.modules, list: async () => [courseModule] },
      },
    });

    const response = await app.request(
      API_PATHS.studentLesson.replace(':lessonId', paid.id),
      { headers: { [TENANT_HEADER]: acme.slug } },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('returns 401 for a preview lesson outside a publicly visible course', async () => {
    const preview = lesson('preview', true);
    const app = appWithCourse(
      deps({ lessons: [preview], getAuthenticatedUser: async () => null }),
      courseFor('course-hidden', false),
      preview.id,
    );

    const response = await app.request(
      API_PATHS.studentLesson.replace(':lessonId', preview.id),
      { headers: { [TENANT_HEADER]: acme.slug } },
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });
});

describe('anonymous public surface routes', () => {
  const space = (input: {
    id: string;
    publicReadOnly: boolean;
    visibility?: Space['visibility'];
    productIds?: string[];
    position?: number;
    archivedAt?: string | null;
  }): Space => ({
    id: input.id,
    tenantId: acme.id,
    slug: input.id,
    name: `Space ${input.id}`,
    description: `About ${input.id}`,
    visibility: input.visibility ?? 'members',
    productIds: input.productIds ?? [],
    publicReadOnly: input.publicReadOnly,
    position: input.position ?? 0,
    archivedAt: input.archivedAt ?? null,
    createdAt: '1998-07-12T00:00:00.000Z',
  });

  const rootPost = (id: string, contextId: string): Post => ({
    id,
    tenantId: acme.id,
    contextKind: 'space',
    contextId,
    rootPostId: id,
    parentPostId: null,
    authorUserId: 'user-author',
    authorDisplay: 'Author',
    authorIsStaff: false,
    body: `Body ${id}`,
    bodyFormat: 'plain',
    createdAt: '1998-07-12T00:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    pinnedAt: null,
  });

  const spaceEvent = (id: string, spaceId: string): SpaceEvent => ({
    id,
    tenantId: acme.id,
    spaceId,
    title: `Event ${id}`,
    description: null,
    startsAt: '2099-07-12T18:00:00.000Z',
    endsAt: '2099-07-12T20:00:00.000Z',
    location: null,
    url: null,
    liveEmbedUrl: null,
    replayUrl: null,
    discussionRootPostId: null,
    createdByUserId: 'user-staff-hidden',
    createdAt: '1998-07-12T00:00:00.000Z',
    updatedAt: null,
    deletedAt: null,
  });

  const publicCourse: Course = {
    id: 'course-open',
    tenantId: acme.id,
    name: 'Open course',
    description: 'Open',
    imageUrl: null,
    moduleOrder: ['module-open'],
    publiclyVisible: true,
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const hiddenCourse: Course = { ...publicCourse, id: 'course-hidden', publiclyVisible: false };

  const previewLesson: CourseLesson = {
    id: 'lesson-preview',
    tenantId: acme.id,
    name: 'Preview lesson',
    isPreview: true,
    contents: [{ type: 'html', html: '<p>free</p>' }],
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const paidLesson: CourseLesson = { ...previewLesson, id: 'lesson-paid', name: 'Paid lesson', isPreview: false };

  const openModule: CourseModule = {
    id: 'module-open',
    tenantId: acme.id,
    courseIds: [publicCourse.id],
    title: 'Open module',
    prefix: null,
    name: 'Open module',
    chapters: [{
      id: 'chapter-open',
      name: 'Open chapter',
      contents: [
        { id: 'content-preview', name: previewLesson.name, lessonId: previewLesson.id },
        { id: 'content-paid', name: paidLesson.name, lessonId: paidLesson.id },
      ],
    }],
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const publicApp = (input: {
    spaces?: Space[];
    posts?: Post[];
    courses?: Course[];
    events?: SpaceEvent[];
    defaultHomeSpaceId?: string | null;
  } = {}) => {
    const spaceRows = input.spaces ?? [];
    const postRows = input.posts ?? [];
    const eventRows = input.events ?? [];
    const base = deps({ lessons: [previewLesson, paidLesson] });
    return buildApp({
      ...base,
      events: {
        ...base.events,
        findById: async (_tenantId, id) => eventRows.find((row) => row.id === id) ?? null,
        listForSpace: async (_tenantId, query) => ({
          events: eventRows.filter(
            (row) => row.spaceId === query.spaceId && row.deletedAt === null,
          ),
          nextCursor: null,
        }),
      },
      eventRsvps: {
        ...base.eventRsvps,
        countsForEvents: async (_tenantId, eventIds) =>
          new Map(eventIds.map((id) => [id, { going: 2, notGoing: 1 }])),
      },
      spaces: {
        ...base.spaces,
        list: async () => spaceRows.filter((row) => row.archivedAt === null),
        findById: async (_tenantId, id) => spaceRows.find((row) => row.id === id) ?? null,
      },
      posts: {
        ...base.posts,
        findById: async (_tenantId, id) => postRows.find((row) => row.id === id) ?? null,
        listThreadsForContext: async (_tenantId, query) => ({
          threads: postRows
            .filter((row) => row.contextId === query.contextId)
            .map((post) => ({ post, replyCount: 0 })),
          nextCursor: null,
        }),
        listRepliesForRoots: async () => new Map(),
        countRepliesIncludingDeleted: async () => new Map(),
        listReplies: async () => [],
      },
      courses: {
        ...base.courses,
        list: async () => input.courses ?? [],
        findById: async (_tenantId, id) => (input.courses ?? []).find((row) => row.id === id) ?? null,
      },
      modules: { ...base.modules, list: async () => [openModule] },
      tenants: {
        ...base.tenants,
        findSettings: async (tenantId) => {
          const settings = await base.tenants.findSettings(tenantId);
          return settings === null
            ? null
            : { ...settings, defaultHomeSpaceId: input.defaultHomeSpaceId ?? null };
        },
      },
    });
  };

  const anonymousRequest = (app: ReturnType<typeof buildApp>, path: string, headers: HeadersInit = {}) =>
    app.request(path, { headers: { [TENANT_HEADER]: acme.slug, ...headers } });

  it('lists public spaces, public courses and sellable locked spaces', async () => {
    const app = publicApp({
      spaces: [
        space({ id: 'open', publicReadOnly: true, position: 1 }),
        space({ id: 'home', publicReadOnly: true, position: 0 }),
        space({ id: 'members-only', publicReadOnly: false }),
        space({ id: 'sellable', publicReadOnly: false, visibility: 'product', productIds: ['acme-published'] }),
        space({ id: 'draft-gated', publicReadOnly: false, visibility: 'product', productIds: ['acme-draft'] }),
      ],
      courses: [publicCourse, hiddenCourse],
    });

    const response = await anonymousRequest(app, API_PATHS.publicNavigation);

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe(`W/"pubnav-${acme.id}-${acme.contentVersion}"`);
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('vary')).toBe(`Host, ${TENANT_HEADER}`);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        navigation: {
          defaultHomeSpaceId: 'home',
          spaces: [{ id: 'home' }, { id: 'open' }],
          courses: [{ id: publicCourse.id, name: publicCourse.name }],
          lockedSpaces: [{ id: 'sellable', productIds: ['acme-published'] }],
        },
      },
    });
  });

  it('revalidates navigation with the content-version ETag', async () => {
    const app = publicApp({ spaces: [space({ id: 'open', publicReadOnly: true })] });
    const etag = `W/"pubnav-${acme.id}-${acme.contentVersion}"`;

    const response = await anonymousRequest(app, API_PATHS.publicNavigation, { 'if-none-match': etag });

    expect(response.status).toBe(304);
    expect(response.headers.get('etag')).toBe(etag);
  });

  it('serves a publicly visible course program with previews unlocked', async () => {
    const app = publicApp({ courses: [publicCourse] });

    const response = await anonymousRequest(
      app,
      API_PATHS.publicCourseStructure.replace(':courseId', publicCourse.id),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe(
      `W/"pubcourse-v2-${acme.id}-${publicCourse.id}-${acme.contentVersion}"`,
    );
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        structure: {
          courseId: publicCourse.id,
          modules: [{
            chapters: [{
              lessons: [
                { lessonId: previewLesson.id, accessStatus: 'fully-accessible' },
                { lessonId: paidLesson.id, accessStatus: 'not-accessible' },
              ],
            }],
          }],
        },
      },
    });
  });

  it('replaces a stored public course body without lesson counts on revalidation', async () => {
    const storedCopy = {
      etag: `W/"pubcourse-${acme.id}-${publicCourse.id}-${acme.contentVersion}"`,
      body: {
        ok: true,
        data: {
          structure: {
            courseId: publicCourse.id,
            name: publicCourse.name,
            accessStatus: 'partially-accessible',
            completionStatus: 'not-completed',
            offer: { description: publicCourse.description, imageUrl: null, salesUrl: null, supportUrl: null, product: null },
            modules: [{
              id: openModule.id,
              name: openModule.name,
              accessStatus: 'partially-accessible',
              completionStatus: 'not-completed',
              chapters: [{
                id: 'chapter-open',
                name: 'Open chapter',
                accessStatus: 'partially-accessible',
                completionStatus: 'not-completed',
                lessons: [
                  { contentId: 'content-preview', lessonId: previewLesson.id, name: previewLesson.name, accessStatus: 'fully-accessible', completionStatus: 'not-completed', isPreview: true },
                  { contentId: 'content-paid', lessonId: paidLesson.id, name: paidLesson.name, accessStatus: 'not-accessible', completionStatus: 'not-completed', isPreview: false },
                ],
              }],
            }],
          },
        },
      },
    };
    const outputSchema = envelopeSchema(courseStructureOutputSchema);
    const storedBody = outputSchema.safeParse(storedCopy.body);
    expect(storedBody.success).toBe(true);
    if (storedBody.success && storedBody.data.ok) {
      expect(storedBody.data.data.structure.modules[0]?.lessonCount).toBeUndefined();
      expect(storedBody.data.data.structure.modules[0]?.previewLessonCount).toBeUndefined();
    }
    const app = publicApp({ courses: [publicCourse] });
    const path = API_PATHS.publicCourseStructure.replace(':courseId', publicCourse.id);

    const response = await anonymousRequest(app, path, { 'if-none-match': storedCopy.etag });

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).not.toBe(storedCopy.etag);
    expect(response.headers.get('cache-control')).toBe('public, no-cache');
    expect(response.headers.get('vary')).toBe(`Host, ${TENANT_HEADER}`);
    const body = outputSchema.parse(await response.json());
    expect(body).toMatchObject({
      ok: true,
      data: { structure: { modules: [{
        lessonCount: 2,
        previewLessonCount: 1,
        chapters: [{ lessonCount: 2, previewLessonCount: 1 }],
      }] } },
    });
    const revalidated = await anonymousRequest(app, path, { 'if-none-match': response.headers.get('etag') ?? '' });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get('etag')).toBe(response.headers.get('etag'));
    expect(revalidated.headers.get('cache-control')).toBe('public, no-cache');
    expect(await revalidated.text()).toBe('');
  });

  it('answers not_found for a course that is not publicly visible', async () => {
    const app = publicApp({ courses: [hiddenCourse] });

    const response = await anonymousRequest(
      app,
      API_PATHS.publicCourseStructure.replace(':courseId', hiddenCourse.id),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it.each([
    ['a letter outside Latin-1', 'course-\u017c'],
    ['an emoji', 'course-\u{1f680}'],
    ['a letter inside Latin-1', 'course-\u00e9'],
    ['a line break', 'course\r\nx-injected: 1'],
    ['a quote', 'course"'],
    ['plain text', 'course-missing'],
  ])('answers not_found without an ETag for an unknown course id with %s', async (_case, courseId) => {
    const app = publicApp({ courses: [publicCourse] });

    const response = await anonymousRequest(
      app,
      API_PATHS.publicCourseStructure.replace(':courseId', encodeURIComponent(courseId)),
    );

    expect(response.status).toBe(404);
    expect(response.headers.has('etag')).toBe(false);
    expect(response.headers.has('x-injected')).toBe(false);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('revalidates a public course program and never an unknown or hidden one', async () => {
    const app = publicApp({ courses: [publicCourse, hiddenCourse] });
    const revalidate = (courseId: string) => anonymousRequest(
      app,
      API_PATHS.publicCourseStructure.replace(':courseId', courseId),
      { 'if-none-match': `W/"pubcourse-v2-${acme.id}-${courseId}-${acme.contentVersion}"` },
    );

    const known = await revalidate(publicCourse.id);
    expect(known.status).toBe(304);
    expect(known.headers.get('etag')).toBe(`W/"pubcourse-v2-${acme.id}-${publicCourse.id}-${acme.contentVersion}"`);
    for (const courseId of [hiddenCourse.id, 'course-missing']) {
      const refused = await revalidate(courseId);
      expect(refused.status).toBe(404);
      expect(refused.headers.has('etag')).toBe(false);
    }
  });

  it.each([
    ['a letter outside Latin-1', 'course-\u017c', 'course-%C5%BC'],
    ['an emoji', 'course-\u{1f680}', 'course-%F0%9F%9A%80'],
    ['a line break', 'course\r\nx-injected: 1', 'course%0D%0Ax-injected%3A%201'],
    ['a control character', 'course\u0001', 'course%01'],
    ['a delete character', 'course\u007f', 'course%7F'],
    ['a letter inside Latin-1', 'course-\u00e9', 'course-\u00e9'],
    ['a tab', 'course\tone', 'course\tone'],
    ['a quote', 'course"', 'course"'],
    ['a percent sign', 'course%25 one', 'course%25 one'],
  ])('answers 200 and 304 for a stored course id with %s', async (_case, courseId, tagText) => {
    const path = API_PATHS.publicCourseStructure.replace(':courseId', encodeURIComponent(courseId));
    const app = publicApp({ courses: [{ ...publicCourse, id: courseId }] });

    const first = await anonymousRequest(app, path);
    const etag = first.headers.get('etag') ?? '';

    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, data: { structure: { courseId } } });
    expect(etag).toBe(`W/"pubcourse-v2-${acme.id}-${tagText}-${acme.contentVersion}"`);
    expect(etag).toMatch(/^[\t\x20-\x7e\x80-\xff]*$/u);
    expect(first.headers.has('x-injected')).toBe(false);

    const unchanged = await anonymousRequest(app, path, { 'if-none-match': etag });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get('etag')).toBe(etag);

    const olderVersion = `W/"pubcourse-v2-${acme.id}-${tagText}-${acme.contentVersion - 1}"`;
    expect((await anonymousRequest(app, path, { 'if-none-match': olderVersion })).status).toBe(200);
  });

  it('serves a viewerless feed and thread for a publicly readable space', async () => {
    const post = rootPost('post-open', 'open');
    const app = publicApp({ spaces: [space({ id: 'open', publicReadOnly: true })], posts: [post] });

    const feed = await anonymousRequest(
      app,
      API_PATHS.publicSpaceFeed.replace(':spaceId', 'open'),
    );
    expect(feed.status).toBe(200);
    expect(feed.headers.get('cache-control')).toBe('no-store');
    expect(await feed.json()).toMatchObject({
      ok: true,
      data: { feed: { spaceId: 'open', isFollowing: false, items: [{ id: post.id, isOwn: false }] } },
    });

    const thread = await anonymousRequest(
      app,
      API_PATHS.publicSpaceThread.replace(':spaceId', 'open').replace(':postId', post.id),
    );
    expect(thread.status).toBe(200);
    expect(await thread.json()).toMatchObject({
      ok: true,
      data: {
        discussion: {
          threads: [{ id: post.id, isOwn: false, replyCount: 0, replies: [] }],
          viewerSubscriptions: {},
        },
      },
    });
  });

  it('answers not_found for spaces that are not publicly readable', async () => {
    const post = rootPost('post-private', 'private');
    const app = publicApp({
      spaces: [
        space({ id: 'private', publicReadOnly: false }),
        space({ id: 'retired', publicReadOnly: true, archivedAt: '1998-07-12T00:00:00.000Z' }),
      ],
      posts: [post],
    });

    for (const spaceId of ['private', 'retired', 'missing']) {
      const feed = await anonymousRequest(app, API_PATHS.publicSpaceFeed.replace(':spaceId', spaceId));
      expect(feed.status).toBe(404);
      expect(await feed.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }

    const thread = await anonymousRequest(
      app,
      API_PATHS.publicSpaceThread.replace(':spaceId', 'private').replace(':postId', post.id),
    );
    expect(thread.status).toBe(404);
  });

  it('answers not_found for a post outside the requested public space', async () => {
    const app = publicApp({
      spaces: [space({ id: 'open', publicReadOnly: true }), space({ id: 'other', publicReadOnly: true })],
      posts: [rootPost('post-other', 'other')],
    });

    const response = await anonymousRequest(
      app,
      API_PATHS.publicSpaceThread.replace(':spaceId', 'open').replace(':postId', 'post-other'),
    );

    expect(response.status).toBe(404);
  });

  it('serves read-only events of a publicly readable space without the creating account', async () => {
    const open = space({ id: 'open', publicReadOnly: true });
    const app = publicApp({ spaces: [open], events: [spaceEvent('event-open', open.id)] });

    const list = await anonymousRequest(app, API_PATHS.publicSpaceEvents.replace(':spaceId', 'open'));
    const detail = await anonymousRequest(
      app,
      API_PATHS.publicSpaceEvent.replace(':spaceId', 'open').replace(':eventId', 'event-open'),
    );

    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      ok: true,
      data: {
        events: [{ id: 'event-open', goingCount: 2, notGoingCount: 1, viewerRsvp: null, liveNow: false }],
      },
    });
    expect(detail.status).toBe(200);
    expect(await detail.text()).not.toContain('user-staff-hidden');
  });

  it('answers not_found for events of spaces that are not publicly readable', async () => {
    const closed = space({ id: 'private', publicReadOnly: false });
    const app = publicApp({ spaces: [closed], events: [spaceEvent('event-private', closed.id)] });

    for (const path of [
      API_PATHS.publicSpaceEvents.replace(':spaceId', 'private'),
      API_PATHS.publicSpaceEvent.replace(':spaceId', 'private').replace(':eventId', 'event-private'),
      API_PATHS.publicSpaceEvent.replace(':spaceId', 'missing').replace(':eventId', 'event-private'),
    ]) {
      const response = await anonymousRequest(app, path);
      expect([path, response.status]).toEqual([path, 404]);
      expect([path, await response.json()]).toMatchObject([path, { ok: false, error: { code: 'not_found' } }]);
    }
  });

  it('answers OPTIONS preflight for every public surface route', async () => {
    const app = publicApp();

    for (const path of [
      API_PATHS.publicNavigation,
      API_PATHS.publicSurfaces,
      API_PATHS.publicCourseStructure.replace(':courseId', publicCourse.id),
      API_PATHS.publicSpaceFeed.replace(':spaceId', 'open'),
      API_PATHS.publicSpaceThread.replace(':spaceId', 'open').replace(':postId', 'post-open'),
      API_PATHS.publicSpaceEvents.replace(':spaceId', 'open'),
      API_PATHS.publicSpaceEvent.replace(':spaceId', 'open').replace(':eventId', 'event-open'),
    ]) {
      const response = await app.request(path, { method: 'OPTIONS' });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    }
  });

  it('returns a tenant_not_found envelope for an unknown host', async () => {
    const app = publicApp();

    const response = await app.request(API_PATHS.publicNavigation, {
      headers: { host: 'missing.localhost:48730' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });

  describe('anonymous threat model', () => {
    const errorCodeSchema = z.object({ error: z.object({ code: z.string() }) });
    const memberRoutes = Object.values(API_ROUTES).filter((route) =>
      route.path.startsWith('/api/')
      && publicRouteManifestEntry(route) === undefined
      && selfAuthenticatingRouteManifestEntry(route) === undefined);

    it('answers unauthorized on every member API route without a session except dormant activation', async () => {
      const memberApp = (base: AppDeps) => buildApp({
        ...base,
        platformReset: {
          environment: 'staging',
          ownerEmails: [],
          productionDatabaseFingerprint: null,
          dataReset: { run: async () => ({ wiped: [] }) },
          audit: { record: async () => undefined },
        },
      });

      const app = memberApp(deps({ authenticated: true }));
      const enabledApp = memberApp(deps({ authenticated: true, oidcProvider: 'enabled' }));
      const withoutSession = (target: typeof app, route: { method: string; path: string }) =>
        target.request(route.path.replace(/:[^/]+/g, 'probe'), {
          method: route.method,
          headers: { host: 'acme.localhost:48730' },
        });

      expect(memberRoutes.map(routeLabel)).toEqual(expect.arrayContaining([...activationRouteLabels]));
      for (const route of activationRoutes) {
        const response = await withoutSession(app, route);
        expect(response.status, routeLabel(route)).toBe(404);
        expect(await response.json(), routeLabel(route)).toEqual(dormantActivationError);
      }

      const verdicts = await Promise.all(memberRoutes.map(async (route) => {
        const target = activationRouteLabels.has(routeLabel(route)) ? enabledApp : app;
        const response = await withoutSession(target, route);
        const payload: unknown = await response.json();
        if (route.path.startsWith('/api/platform/sign-in-clients/')) {
          expect(response.status, routeLabel(route)).toBe(404);
          expect(payload, routeLabel(route)).toEqual(dormantActivationError);
          return `${route.method} ${route.path} issuer boundary`;
        }
        const body = errorCodeSchema.safeParse(payload);
        return `${route.method} ${route.path} ${response.status} ${body.success ? body.data.error.code : 'ok'}`;
      }));

      expect(memberRoutes.length).toBeGreaterThan(150);
      expect(verdicts.filter((verdict) => !verdict.endsWith('401 unauthorized') && !verdict.endsWith('issuer boundary'))).toEqual([]);
    });

    it('varies every anonymous surface on the tenant and keeps hits and misses cached honestly', async () => {
      const openPost = rootPost('post-open', 'open');
      const app = publicApp({
        spaces: [space({ id: 'open', publicReadOnly: true }), space({ id: 'private', publicReadOnly: false })],
        posts: [openPost],
        courses: [publicCourse, hiddenCourse],
      });
      const thread = (spaceId: string) => API_PATHS.publicSpaceThread
        .replace(':spaceId', spaceId)
        .replace(':postId', openPost.id);

      for (const surface of [
        { path: API_PATHS.publicOffer, status: 200, cacheControl: 'public, no-cache' },
        { path: API_PATHS.publicNavigation, status: 200, cacheControl: 'public, no-cache' },
        { path: API_PATHS.publicSurfaces, status: 200, cacheControl: 'public, max-age=30' },
        {
          path: API_PATHS.publicCourseStructure.replace(':courseId', publicCourse.id),
          status: 200,
          cacheControl: 'public, no-cache',
        },
        {
          path: API_PATHS.publicCourseStructure.replace(':courseId', hiddenCourse.id),
          status: 404,
          cacheControl: 'no-store',
        },
        { path: API_PATHS.publicSpaceFeed.replace(':spaceId', 'open'), status: 200, cacheControl: 'no-store' },
        { path: API_PATHS.publicSpaceFeed.replace(':spaceId', 'private'), status: 404, cacheControl: 'no-store' },
        { path: thread('open'), status: 200, cacheControl: 'no-store' },
        { path: thread('private'), status: 404, cacheControl: 'no-store' },
        { path: API_PATHS.publicSpaceEvents.replace(':spaceId', 'open'), status: 200, cacheControl: 'no-store' },
        { path: API_PATHS.publicSpaceEvents.replace(':spaceId', 'private'), status: 404, cacheControl: 'no-store' },
      ]) {
        const response = await anonymousRequest(app, surface.path);
        expect([
          surface.path,
          response.status,
          response.headers.get('vary'),
          response.headers.get('cache-control'),
        ]).toEqual([surface.path, surface.status, `Host, ${TENANT_HEADER}`, surface.cacheControl]);
      }
    });

    it('keeps author accounts and viewer state out of public post payloads', async () => {
      const post = {
        ...rootPost('post-open', 'open'),
        authorUserId: 'user-hidden-account',
        authorDisplay: 'Pseudonym',
      };
      const app = publicApp({ spaces: [space({ id: 'open', publicReadOnly: true })], posts: [post] });

      const feed = await anonymousRequest(app, API_PATHS.publicSpaceFeed.replace(':spaceId', 'open'));
      const thread = await anonymousRequest(
        app,
        API_PATHS.publicSpaceThread.replace(':spaceId', 'open').replace(':postId', post.id),
      );

      for (const response of [feed, thread]) {
        const body = await response.text();
        expect(response.status).toBe(200);
        expect(body).not.toContain(post.authorUserId);
        expect(body).toContain(post.authorDisplay);
      }
    });

    it('rejects a public feed page above the clamped limit', async () => {
      const app = publicApp({ spaces: [space({ id: 'open', publicReadOnly: true })] });

      const response = await anonymousRequest(
        app,
        `${API_PATHS.publicSpaceFeed.replace(':spaceId', 'open')}?limit=1000`,
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    });

    it('reads the public surface through the resolved tenant only', async () => {
      const openSpace = space({ id: 'open', publicReadOnly: true });
      const post = rootPost('post-open', openSpace.id);
      const base = deps({ lessons: [previewLesson, paidLesson] });
      const forAcme = <T>(tenantId: string, rows: T[]): T[] => (tenantId === acme.id ? rows : []);
      const app = buildApp({
        ...base,
        spaces: {
          ...base.spaces,
          list: async (tenantId) => forAcme(tenantId, [openSpace]),
          findById: async (tenantId, id) => forAcme(tenantId, [openSpace]).find((row) => row.id === id) ?? null,
        },
        posts: {
          ...base.posts,
          findById: async (tenantId, id) => forAcme(tenantId, [post]).find((row) => row.id === id) ?? null,
          listThreadsForContext: async (tenantId) => ({
            threads: forAcme(tenantId, [{ post, replyCount: 0 }]),
            nextCursor: null,
          }),
          listRepliesForRoots: async () => new Map(),
          countRepliesIncludingDeleted: async () => new Map(),
          listReplies: async () => [],
        },
        courses: {
          ...base.courses,
          list: async (tenantId) => forAcme(tenantId, [publicCourse]),
          findById: async (tenantId, id) => forAcme(tenantId, [publicCourse]).find((row) => row.id === id) ?? null,
        },
        modules: { ...base.modules, list: async () => [openModule] },
      });
      const asGlobex = (path: string) => app.request(path, { headers: { [TENANT_HEADER]: globex.slug } });

      const navigation = await asGlobex(API_PATHS.publicNavigation);
      expect(navigation.status).toBe(200);
      expect(await navigation.json()).toMatchObject({
        ok: true,
        data: { navigation: { defaultHomeSpaceId: null, spaces: [], courses: [], lockedSpaces: [] } },
      });

      for (const path of [
        API_PATHS.publicCourseStructure.replace(':courseId', publicCourse.id),
        API_PATHS.publicSpaceFeed.replace(':spaceId', openSpace.id),
        API_PATHS.publicSpaceThread.replace(':spaceId', openSpace.id).replace(':postId', post.id),
      ]) {
        const response = await asGlobex(path);
        expect([path, response.status]).toEqual([path, 404]);
        expect([path, await response.json()]).toMatchObject([path, { ok: false, error: { code: 'not_found' } }]);
      }
    });
  });
});

describe('public auth-config route', () => {
  it('reports public capabilities with CORS headers when no credentials are configured', async () => {
    const app = buildApp(deps());

    const response = await app.request(API_PATHS.authConfig);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(body).toMatchObject({
      ok: true,
      data: {
        googleEnabled: false,
        passkeysEnabled: true,
        totpEnabled: true,
        exposeMagicLinks: false,
      },
    });
  });

  it('handles auth-config preflight before auth middleware', async () => {
    const response = await buildApp(deps()).request(API_PATHS.authConfig, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://creator.example',
        'access-control-request-method': 'GET',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
  });

  it('reports Google enabled when the composition provides credentials', async () => {
    const app = buildApp({ ...deps(), authConfig: { googleEnabled: true } });

    const response = await app.request(API_PATHS.authConfig);
    const body: unknown = await response.json();

    expect(body).toMatchObject({ ok: true, data: { googleEnabled: true } });
  });

  it('hides Google on a verified custom domain the OAuth callback cannot return to', async () => {
    const app = buildApp({
      ...deps({
        domains: [tenantDomainFixture({
          id: 'domain-acme',
          tenantId: acme.id,
          domain: 'learn.acme.example',
          kind: 'custom',
          verified: true,
        })],
      }),
      authConfig: { googleEnabled: true },
    });

    const response = await app.request(API_PATHS.authConfig, { headers: { host: 'learn.acme.example' } });
    const body: unknown = await response.json();

    expect(body).toMatchObject({ ok: true, data: { googleEnabled: false, passkeysEnabled: true } });
  });

});

describe('public auth-resolve route', () => {
  const resolve = (
    app: ReturnType<typeof buildApp>,
    email: string,
    host = 'acme.localhost:48730',
  ) =>
    app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: { host, 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });

  it('answers every address on every tenant with the same methods and status', async () => {
    const app = buildApp(deps());
    for (const host of ['acme.localhost:48730', 'globex.localhost:48730', 'start.localhost:48730']) {
      for (const email of ['creator@together.dev', 'student@together.dev', 'nobody@example.com']) {
        const response = await resolve(app, email, host);
        expect([host, email, response.status]).toEqual([host, email, 200]);
        expect(await response.json()).toEqual({
          ok: true,
          data: { methods: ['password', 'passkey', 'magic-link'] },
        });
      }
    }
  });

  it('rejects a payload without a usable identifier', async () => {
    const app = buildApp(deps());

    const response = await resolve(app, 'not-an-email');

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  const verifiedDomain = tenantDomainFixture({
    id: 'domain-acme',
    tenantId: acme.id,
    domain: 'learn.acme.example',
    kind: 'custom' as const,
    verified: true,
  });

  const preflight = (app: ReturnType<typeof buildApp>, origin: string) =>
    app.request(API_PATHS.authResolve, {
      method: 'OPTIONS',
      headers: {
        host: 'acme.localhost:48730',
        origin,
        'access-control-request-method': 'POST',
      },
    });

  it('answers the preflight of a tenant subdomain, the platform host and a verified domain', async () => {
    const app = buildApp(deps({ domains: [verifiedDomain] }));

    for (const origin of [
      'http://acme.localhost:48730',
      'http://start.localhost:48730',
      'https://learn.acme.example',
    ]) {
      const response = await preflight(app, origin);
      expect([origin, response.status]).toEqual([origin, 204]);
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      expect(response.headers.get('access-control-allow-methods')).toContain('POST');
      expect(response.headers.get('vary')).toContain('Origin');
    }
  });

  it('refuses the preflight of a foreign origin, an unverified domain and a missing origin', async () => {
    const app = buildApp(deps({
      domains: [{ ...verifiedDomain, id: 'domain-pending', domain: 'pending.acme.example', verified: false }],
    }));

    for (const origin of ['https://creator.example', 'https://pending.acme.example']) {
      const response = await preflight(app, origin);
      expect([origin, response.status]).toEqual([origin, 403]);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    const bare = await app.request(API_PATHS.authResolve, {
      method: 'OPTIONS',
      headers: { host: 'acme.localhost:48730', 'access-control-request-method': 'POST' },
    });
    expect(bare.status).toBe(403);
  });

  it.each([
    ['a quote in a path', 'http://acme.localhost:48730/p"q'],
    ['a Latin-1 letter in a path', 'http://acme.localhost:48730/\u00e9'],
    ['user information', 'http://user@acme.localhost:48730'],
    ['an upper-case host', 'http://ACME.localhost:48730'],
  ])('answers only the serialised origin when the Origin header holds %s', async (_name, origin) => {
    const app = buildApp(deps());
    const answers = await Promise.all([API_PATHS.authResolve, API_PATHS.submitSurvey.replace(':slug', 'feedback')]
      .flatMap((path) => ['OPTIONS', 'POST'].map((method) => app.request(path, {
        method,
        headers: { host: 'acme.localhost:48730', origin, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ email: 'student@together.dev' }) } : {}),
      }))));

    expect(answers.map((answer) => answer.headers.get('access-control-allow-origin')))
      .toEqual(answers.map(() => 'http://acme.localhost:48730'));
  });

  it('never answers the lookup with a wildcard and withholds it from a foreign origin', async () => {
    const app = buildApp(deps());

    const allowed = await app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        origin: 'http://acme.localhost:48730',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email: 'student@together.dev' }),
    });
    const foreign = await app.request(API_PATHS.authResolve, {
      method: 'POST',
      headers: {
        host: 'acme.localhost:48730',
        origin: 'https://creator.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email: 'student@together.dev' }),
    });

    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://acme.localhost:48730');
    expect(foreign.status).toBe(200);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    expect(foreign.headers.get('vary')).toContain('Origin');
  });
});

describe('tenant creation verdict route', () => {
  it.each([
    { tenantCreationMode: 'open' as const, canCreateTenant: true },
    { tenantCreationMode: 'closed' as const, canCreateTenant: false },
  ])('exposes $canCreateTenant in $tenantCreationMode mode', async (input) => {
    const response = await scopedApp('none', {
      overrides: { tenantCreationMode: input.tenantCreationMode },
    }).request(API_PATHS.tenants);
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      data: { canCreateTenant: input.canCreateTenant },
    });
  });
});

type RequestMagicLinkInput = Parameters<AppDeps['authPort']['requestMagicLink']>[0];
type DeliveryContext = Parameters<AppDeps['auth']['setMagicLinkDeliveryContext']>[1];
type ResetDeliveryContext = Parameters<AppDeps['auth']['setResetPasswordDeliveryContext']>[1];
type VerificationDeliveryContext = Parameters<AppDeps['auth']['setEmailVerificationDeliveryContext']>[1];

interface Captured {
  request: RequestMagicLinkInput | null;
  context: { email: string; context: DeliveryContext } | null;
  resetContext: { email: string; context: ResetDeliveryContext } | null;
  verificationContext: { email: string; context: VerificationDeliveryContext } | null;
}

const capturingApp = (
  input: Parameters<typeof deps>[0] = {},
): { app: ReturnType<typeof buildApp>; captured: Captured } => {
  const captured: Captured = {
    request: null,
    context: null,
    resetContext: null,
    verificationContext: null,
  };
  const base = deps(input);
  const app = buildApp({
    ...base,
    authPort: {
      ...base.authPort,
      requestMagicLink: async (input) => {
        captured.request = input;
      },
    },
    auth: {
      ...base.auth,
      setMagicLinkDeliveryContext: (email, context) => {
        captured.context = { email, context };
      },
      setResetPasswordDeliveryContext: (email, context) => {
        captured.resetContext = { email, context };
      },
      setEmailVerificationDeliveryContext: (email, context) => {
        captured.verificationContext = { email, context };
      },
    },
    devMagicLinks: {
      findByEmail: async (email) =>
        captured.request?.baseUrl === undefined
          ? null
          : {
              email,
              url: `${captured.request.baseUrl}/magic/verify?token=tok`,
              token: 'tok',
            },
    },
    devEndpoints: { simulatedPayments: true, exposeMagicLinks: true },
  });
  return { app, captured };
};

const purchase = (
  app: ReturnType<typeof buildApp>,
  headers: Record<string, string>,
  body: Record<string, unknown>,
) =>
  app.request(API_PATHS.devSimulatePurchase, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const consentApp = (simulatedPayments: boolean, authTrustedProxyHeader: string | null = null, surfaces?: SurfaceScenario) => {
  const recorded: TermsConsent[] = [];
  const captures = new Map<
    string,
    Parameters<AppDeps['checkoutConsentCaptures']['create']>[1]
  >();
  const base = deps(surfaces === undefined ? {} : { surfaces });
  const checkoutSessions: Parameters<AppDeps['payment']['createCheckoutSession']>[0][] = [];
  const app = buildApp({
    ...base,
    tenants: {
      ...base.tenants,
      findSettings: async (tenantId) =>
        tenantId === acme.id
          ? {
              name: acme.name,
              socialLinks: [],
              signInNotice: { enabled: false, text: '' },
              billingPortalUrl: null,
              bunnyStreamLibraryId: null,
              bunnyStreamCdnHostname: null,
              logoUrl: null,
              logoDarkUrl: null,
              accentColor: null,
              accentLight: null,
              faviconUrl: null,
              ogTitle: null,
              ogDescription: null,
              ogImageUrl: null,
              supportEmail: null,
              supportUrl: null,
              termsUrl: 'https://acme.example/terms-v2',
              privacyUrl: 'https://acme.example/privacy-v3',
              defaultHomeSpaceId: null,
            }
          : null,
    },
    consents: {
      ...base.consents,
      record: async (_tenantId, consent) => {
        recorded.push(consent);
      },
    },
    payment: {
      ...base.payment,
      createCheckoutSession: async (input) => {
        checkoutSessions.push(input);
        return ok({ url: 'https://checkout.local/cs', sessionId: 'cs' });
      },
    },
    checkoutConsentCaptures: {
      create: async (_tenantId, capture) => {
        captures.set(capture.id, structuredClone(capture));
      },
      findById: async (_tenantId, id) =>
        structuredClone(captures.get(id)?.capture ?? null),
    },
    tenantSecrets: {
      ...base.tenantSecrets,
      findByKey: async (tenantId, key) => ({
        id: `secret-${key}`,
        tenantId,
        key,
        ciphertext: 'ciphertext',
        iv: 'iv',
        authTag: 'auth-tag',
        maskedPreview: '••••text',
        updatedAt: '1998-07-12T00:00:00.000Z',
      }),
    },
    devEndpoints: { simulatedPayments, exposeMagicLinks: false },
    authTrustedProxyHeader,
  });
  return { app, captures, checkoutSessions, recorded };
};

describe('checkout consent evidence attribution', () => {
  const startCheckout = (
    app: ReturnType<typeof buildApp>,
    headers: Record<string, string>,
  ) =>
    app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'acme.localhost:48730',
        'user-agent': 'Checkout Browser/1.0',
        ...headers,
      },
      body: JSON.stringify({
        email: 'buyer@together.dev',
        productId: 'acme-published',
        termsAccepted: true,
      }),
    });

  it('takes the client IP from the configured trusted proxy header', async () => {
    const { app, captures } = consentApp(false, 'x-forwarded-for');

    expect((await startCheckout(app, { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200);
    expect(captures.get('id-1')?.capture).toMatchObject({
      ip: '203.0.113.8',
      userAgent: 'Checkout Browser/1.0',
    });
  });

  it('drops a spoofed forwarding header when no proxy header is trusted', async () => {
    const { app, captures } = consentApp(false);

    expect((await startCheckout(app, { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200);
    const capture = captures.get('id-1')?.capture;
    expect(capture).toMatchObject({ userAgent: 'Checkout Browser/1.0' });
    expect(capture).not.toHaveProperty('ip');
  });
});

const installCheckoutOrderStore = (base: AppDeps) => {
  const orders: Order[] = [];
  base.orders.create = async (tenantId, order) => { orders.push({ ...order, tenantId }); };
  base.paymentRefunds.findOrderByProviderObjectIds = async (tenantId, ids, mode, provider) =>
    orders.find((order) => order.tenantId === tenantId
      && (mode === undefined || order.mode === mode)
      && (provider === undefined || order.provider === provider)
      && ids.checkoutSession !== undefined
      && order.providerObjectIds.checkoutSession === ids.checkoutSession) ?? null;
  return orders;
};

describe('checkout consent ordering', () => {
  it.each(SURFACE_SCENARIOS)('sends checkout consent confirmations to the member surface with $name', async (scenario) => {
    const { app, captures } = consentApp(false, null, scenario);
    const response = await app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: surfaceHostIn(scenario, 'checkout') },
      body: JSON.stringify({ email: 'buyer@together.dev', productId: 'acme-published', termsAccepted: true }),
    });
    expect(response.status).toBe(200);
    expect(captures.get('id-1')?.capture.confirmationBaseUrl).toBe(`${surfaceOriginIn(scenario, 'member')}/marketing/confirm`);
  });

  it('does not record consent when a real checkout session is only started', async () => {
    const { app, captures, checkoutSessions, recorded } = consentApp(false);
    const request = (productId: string) =>
      app.request(API_PATHS.checkoutSession, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'acme.localhost:48730' },
        body: JSON.stringify({
          email: 'buyer@together.dev',
          productId,
          termsAccepted: true,
        }),
      });

    expect((await request('missing-product')).status).toBe(404);
    expect(recorded).toEqual([]);
    expect((await request('acme-published')).status).toBe(200);
    expect(recorded).toEqual([]);
    expect(checkoutSessions[0]?.checkoutConsentCaptureId).toBe('id-1');
    expect(captures.get('id-1')?.capture).toMatchObject({
      termsAccepted: true,
      selectedDefinitionIds: [],
      attachedDefinitionIds: [],
      collectedAt: '1998-07-12T00:00:00.000Z',
      confirmationBaseUrl: 'http://acme.localhost:48730/marketing/confirm',
    });
  });

  it('records simulated-checkout consent only after purchase fulfillment', async () => {
    const { app, recorded } = consentApp(true);

    expect(
      (
        await purchase(
          app,
          { host: 'acme.localhost:48730' },
          { email: 'buyer@together.dev', productId: 'missing-product', termsAccepted: true },
        )
      ).status,
    ).toBe(404);
    expect(recorded).toEqual([]);

    expect(
      (
        await purchase(
          app,
          { host: 'acme.localhost:48730' },
          { email: 'buyer@together.dev', productId: 'acme-published', termsAccepted: true },
        )
      ).status,
    ).toBe(200);
    expect(recorded).toEqual([
      expect.objectContaining({
        email: 'buyer@together.dev',
        termsUrl: 'https://acme.example/terms-v2',
        privacyUrl: 'https://acme.example/privacy-v3',
        acceptedAt: '1998-07-12T00:00:00.000Z',
      }),
    ]);
  });

  it('records locally captured consent and replays pending consent after a real webhook without repeating fulfillment', async () => {
    const definitionId = 'webhook-news';
    const attached = {
      ...product({
        id: 'webhook-product',
        tenantId: acme.id,
        title: 'Webhook Product',
        published: true,
      }),
      checkoutConsentDefinitionIds: [definitionId],
    };
    const marketing = marketingDeps();
    await marketing.definitions.create(
      acme.id,
      {
        id: definitionId,
        tenantId: acme.id,
        key: definitionId,
        kind: 'optional_marketing',
        channel: 'email',
        doubleOptIn: false,
        documentRef: { mode: 'url', url: 'https://acme.example/webhook-news' },
        status: 'active',
        createdAt: '1998-07-12T00:00:00.000Z',
        updatedAt: '1998-07-12T00:00:00.000Z',
      },
      {
        id: `${definitionId}-v1`,
        tenantId: acme.id,
        definitionId,
        version: 1,
        label: 'Webhook news',
        documentVersionRef: {
          mode: 'url',
          url: 'https://acme.example/webhook-news',
        },
        createdAt: '1998-07-12T00:00:00.000Z',
        createdBy: null,
      },
    );
    const { repository: autoInvoiceJobs, jobs: durableJobs } = createAutoInvoiceJobFake();
    const consentJobs: CheckoutConsentJob[] = [];
    let captureRestored = false;
    const recorded: TermsConsent[] = [];
    const order: Order = {
      mode: 'live',
      id: 'order-webhook',
      tenantId: acme.id,
      memberId: 'member-webhook',
      productId: attached.id,
      priceId: null,
      kind: 'one_time',
      status: 'paid',
      amountCents: 1000,
      currency: 'PLN',
      provider: 'stripe',
      providerObjectIds: { checkoutSession: 'cs_webhook' },
      couponId: null,
      discountCents: 0,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const event: PaymentWebhookEvent = {
      id: 'evt_webhook',
      type: 'checkout.session.completed',
      objectId: 'cs_webhook',
      checkoutSession: {
        email: 'webhook-buyer@together.dev',
        subscriptionId: null,
        paymentIntentId: 'pi_webhook',
        metadata: {
          tenantId: acme.id,
          productId: attached.id,
          priceId: null,
          memberEmail: null,
          language: 'pl',
          checkoutConsentCaptureId: 'capture-webhook',
        },
      },
    };
    const claimedEvents = new Set<string>();
    let orderResult: Order | null = order;
    const orderLookups: Record<string, string>[] = [];
    const logger = { error: vi.fn(), warn: vi.fn() };
    const base = deps({
      products: [attached],
      autoInvoiceJobs,
      paymentRefunds: {
        findOrderByProviderObjectIds: async () => orderResult,
        findLatestSubscriptionOrder: async () => null,
        listAccessRetainingOrdersForMemberProduct: async () => [],
        markOrderRefunded: async () => null,
        markOrderPartiallyRefunded: async () => null,
        markOrderPaid: async () => null,
        hasOtherFailedSubscriptionInvoice: async () => false,
        attachPaymentReferences: async () => undefined,
        revokeTransferredAccess: async () => 0,
      },
    });
    let invoiceRequests = 0;
    const webhookDeps = {
      ...base,
      marketing,
      logger,
      tenants: {
        ...base.tenants,
        findSettings: async (tenantId) =>
          tenantId === acme.id
            ? {
                name: acme.name,
                socialLinks: [],
                signInNotice: { enabled: false, text: '' },
                billingPortalUrl: null,
                bunnyStreamLibraryId: null,
                bunnyStreamCdnHostname: null,
                logoUrl: null,
                logoDarkUrl: null,
                accentColor: null,
                accentLight: null,
                faviconUrl: null,
                ogTitle: null,
                ogDescription: null,
                ogImageUrl: null,
                supportEmail: null,
                supportUrl: null,
                termsUrl: 'https://acme.example/terms-v2',
                privacyUrl: 'https://acme.example/privacy-v3',
                defaultHomeSpaceId: null,
                autoIssueInvoices: true,
                autoIssueInvoiceScope: 'all',
                invoiceVatRatePercent: 23,
                invoicingProvider: 'ifirma',
                invoiceSellerName: 'Acme',
                invoiceSellerAddress: 'Warsaw',
              }
            : null,
      },
      orderDetails: {
        findById: async () => ({
          ...order,
          billing: null,
          memberEmail: 'webhook-buyer@together.dev',
          memberName: 'Webhook Buyer',
          productTitle: attached.title,
          couponCode: null,
        }),
      },
      invoices: {
        ...base.invoices,
        create: async () => {
          invoiceRequests += 1;
          return true;
        },
      },
      consents: {
        ...base.consents,
        record: async (_tenantId, consent) => {
          recorded.push(consent);
        },
      },
      checkoutConsentCaptures: {
        create: async () => undefined,
        findById: async (_tenantId, id) =>
          id === 'capture-webhook' || (captureRestored && id === 'capture-gone')
            ? {
                termsAccepted: true,
                selectedDefinitionIds: [definitionId],
                attachedDefinitionIds: [definitionId],
                collectedAt: '1998-07-12T00:00:00.000Z',
                confirmationBaseUrl: 'https://acme.example/marketing/confirm',
                ip: '203.0.113.90',
                userAgent: 'Webhook Browser/99',
              }
            : null,
      },
      payment: {
        ...base.payment,
        verifyWebhookEvent: async () => ok({ ...event, livemode: true }),
      },
      processedPaymentEvents: {
        claim: async (_tenantId, paymentEvent) => {
          if (claimedEvents.has(paymentEvent.id)) return 'processed';
          claimedEvents.add(paymentEvent.id);
          return 'claimed';
        },
        finalize: async () => undefined,
        release: async () => undefined,
      },
      paymentRefunds: {
        ...base.paymentRefunds,
        findOrderByProviderObjectIds: async (_tenantId, providerObjectIds, mode) => {
          orderLookups.push(providerObjectIds);
          return mode !== 'test' && orderResult?.providerObjectIds['checkoutSession'] === providerObjectIds['checkoutSession']
            ? orderResult
            : null;
        },
      },
      prices: {
        ...base.prices,
        findById: async (_tenantId, priceId) =>
          priceId === 'price-webhook-monthly'
            ? {
                id: priceId,
                tenantId: acme.id,
                productId: attached.id,
                kind: 'recurring',
                interval: 'month',
                amountCents: 900,
                currency: 'PLN',
                active: true,
                createdAt: '1998-07-12T00:00:00.000Z',
              }
            : null,
      },
      devEndpoints: { simulatedPayments: false, exposeMagicLinks: false },
    } satisfies AppDeps;
    webhookDeps.configSources = {
      ...webhookDeps.configSources,
      readInvoicing: (tenantId) => workspaceInvoicingConfigReader({
        tenants: { findSettings: (id) => webhookDeps.tenants.findSettings(id) },
        tenantSecrets: { findByKey: (id, key) => webhookDeps.tenantSecrets.findByKey(id, key) },
      }).readInvoicing(tenantId),
    };
    webhookDeps.paymentTransaction = {
      run: async (operation) => base.paymentTransaction.run((transaction) => operation({
        ...transaction,
        checkoutConsentJobs: {
          enqueue: async (tenantId, job) => {
            if (!consentJobs.some((row) => row.tenantId === tenantId && row.checkoutSessionId === job.checkoutSessionId)) {
              consentJobs.push(job);
            }
          },
          lockPending: async (tenantId, checkoutSessionId) =>
            consentJobs.find((row) => row.tenantId === tenantId && row.checkoutSessionId === checkoutSessionId && row.completedAt === null) ?? null,
          complete: async (tenantId, checkoutSessionId, completedAt) => {
            const job = consentJobs.find((row) => row.tenantId === tenantId && row.checkoutSessionId === checkoutSessionId);
            if (job !== undefined) job.completedAt = completedAt;
          },
        },
        consentTransaction: {
          run: (nested) => transaction.consentTransaction.run((repositories) => nested({
            ...repositories,
            consents: webhookDeps.consents,
            marketingConsents: marketing.marketingConsents,
            confirmations: marketing.confirmations,
          })),
        },
        consents: webhookDeps.consents,
        marketingConsents: marketing.marketingConsents,
        confirmations: marketing.confirmations,
        paymentRefunds: webhookDeps.paymentRefunds,
        processedPaymentEvents: webhookDeps.processedPaymentEvents,
      })),
    };
    webhookDeps.stripeWebhookSource = createStripeWebhookSourceFake(() => webhookDeps);
    const app = buildApp(webhookDeps);
    const deliver = () =>
      app.request('/api/webhooks/stripe/t-acme', {
        method: 'POST',
        headers: { 'stripe-signature': 'test-signature' },
        body: '{}',
      });

    expect((await deliver()).status).toBe(200);
    expect(invoiceRequests).toBe(0);
    expect(orderLookups).toEqual([{ checkoutSession: 'cs_webhook', paymentIntent: 'pi_webhook' }, { checkoutSession: 'cs_webhook' }, { checkoutSession: 'cs_webhook' }]);
    expect(durableJobs).toMatchObject([{ webhookEventId: 'evt_webhook', status: 'queued' }]);
    orderLookups.length = 0;
    expect((await deliver()).status).toBe(200);
    expect(invoiceRequests).toBe(0);
    expect(durableJobs).toHaveLength(1);
    expect(await dispatchAutoInvoiceJobs({
      jobs: autoInvoiceJobs,
      invoices: webhookDeps.invoices,
      invoicing: webhookDeps.invoicing,
      orderDetails: webhookDeps.orderDetails,
      tenants: webhookDeps.tenants,
      tenantSecrets: webhookDeps.tenantSecrets,
      secretCrypto: webhookDeps.secretCrypto,
      configSources: webhookDeps.configSources,
      ids: webhookDeps.ids,
      clock: webhookDeps.clock,
      crossBorder: null,
      ...(webhookDeps.ksef === undefined ? {} : { ksef: webhookDeps.ksef }),
    })).toMatchObject({ ok: true, value: { processedCount: 1 } });
    expect(invoiceRequests).toBe(1);
    expect(durableJobs).toMatchObject([{ webhookEventId: 'evt_webhook', status: 'completed' }]);
    expect(recorded).toEqual([
      expect.objectContaining({
        email: 'webhook-buyer@together.dev',
        source: 'checkout',
      }),
    ]);
    expect(
      await marketing.marketingConsents.listByEmail(
        acme.id,
        'webhook-buyer@together.dev',
      ),
    ).toMatchObject([
      {
        status: 'granted',
        evidence: {
          ip: '203.0.113.90',
          userAgent: 'Webhook Browser/99',
          proofRef: `product:${attached.id};order:${order.id}`,
        },
      },
    ]);
    expect(logger.error).not.toHaveBeenCalled();

    event.id = 'evt_webhook_subscription';
    event.objectId = 'cs_webhook_subscription';
    if (event.checkoutSession !== null) {
      event.checkoutSession.subscriptionId = 'sub_webhook';
      event.checkoutSession.metadata.priceId = 'price-webhook-monthly';
    }
    orderResult = {
      ...order,
      id: 'order-webhook-subscription',
      priceId: 'price-webhook-monthly',
      kind: 'recurring',
      providerObjectIds: {
        checkoutSession: 'cs_webhook_subscription',
        subscription: 'sub_webhook',
      },
    };
    expect((await deliver()).status).toBe(200);
    expect(orderLookups.at(-1)).toEqual({
      checkoutSession: 'cs_webhook_subscription',
    });

    event.id = 'evt_webhook_missing_order';
    event.objectId = 'cs_webhook_missing_order';
    orderResult = null;
    expect((await deliver()).status).toBe(500);
    expect(durableJobs).not.toContainEqual(expect.objectContaining({ webhookEventId: event.id }));

    const grantedBefore = await marketing.marketingConsents.listByEmail(
      acme.id,
      'webhook-buyer@together.dev',
    );
    event.id = 'evt_webhook_missing_capture';
    event.objectId = 'cs_webhook_missing_capture';
    orderResult = {
      ...order,
      id: 'order-webhook-missing-capture',
      providerObjectIds: { checkoutSession: event.objectId },
    };
    if (event.checkoutSession !== null) {
      event.checkoutSession.metadata.checkoutConsentCaptureId = 'capture-gone';
      event.checkoutSession.email = 'replay-buyer@example.test';
    }
    const recordedBefore = recorded.length;
    expect((await deliver()).status).toBe(200);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[checkout-consent] pending tenant=t-acme event=evt_webhook_missing_capture capture=capture-gone'));
    expect(recorded).toHaveLength(recordedBefore);
    expect(
      await marketing.marketingConsents.listByEmail(acme.id, 'webhook-buyer@together.dev'),
    ).toEqual(grantedBefore);

    expect(consentJobs).toMatchObject([{
      tenantId: acme.id,
      checkoutSessionId: 'cs_webhook_missing_capture',
      captureId: 'capture-gone',
      completedAt: null,
    }]);
    expect(await marketing.marketingConsents.listByEmail(acme.id, 'replay-buyer@example.test')).toEqual([]);
    const invoiceJobsBeforeReplay = structuredClone(durableJobs);
    const createOrder = vi.spyOn(base.orders, 'create');
    captureRestored = true;
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const replay = await deliver();
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({
        ok: true,
        data: { received: true, processed: false },
      });
      expect(recorded).toHaveLength(recordedBefore + 1);
      expect(await marketing.marketingConsents.listByEmail(acme.id, 'replay-buyer@example.test')).toMatchObject([{
        status: 'granted',
        evidence: { proofRef: `product:${attached.id};order:${consentJobs[0]?.orderId}` },
      }]);
      expect(consentJobs).toHaveLength(1);
      expect(consentJobs[0]?.completedAt).toBe(base.clock.nowIso());
      expect(durableJobs).toEqual(invoiceJobsBeforeReplay);
      expect(createOrder).not.toHaveBeenCalled();
    }

    event.id = 'evt_webhook_consent_storage';
    webhookDeps.paymentTransaction.run = async () => err(internal('Consent storage unavailable'));
    expect((await deliver()).status).toBe(500);
    expect(logger.error).toHaveBeenCalledWith(
      '[stripe-webhook] tenant=t-acme event=evt_webhook_consent_storage capture=capture-gone error=internal:failure chain=[{"name":"Error","message":"Consent storage unavailable","code":"internal"}]',
    );
  });

  it.each([false, true])('records a signed shared-account checkout only in its workspace and once (foreign endpoint first: %s)', async (foreignFirst) => {
    const studio: Tenant = { ...acme, id: 't-studio', slug: 'studio', name: 'Studio' };
    const members: Member[] = [];
    const ledger = new Map<string, Parameters<AppDeps['processedPaymentEvents']['claim']>[1]>();
    const finalized = new Set<string>();
    const base = deps({ tenants: [acme, studio], members });
    const orders = installCheckoutOrderStore(base);
    const secrets = new Map([
      [acme.id, 'whsec_acme_endpoint'], [studio.id, 'whsec_studio_endpoint'],
    ]);
    base.secretResolver.resolve = async (tenantId, key) => {
      if (key !== 'stripe.webhookSecret') throw new Error('Unexpected secret slot');
      const secret = secrets.get(tenantId);
      if (secret === undefined) throw new Error('Unknown workspace');
      return ok(secret);
    };
    base.payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
      resolver: { resolve: async () => { throw new Error('Unexpected Stripe API lookup'); } },
      clientFactory: () => { throw new Error('Unexpected Stripe API client'); },
    }));
    base.processedPaymentEvents = {
      claim: async (tenantId, event) => {
        const key = `${tenantId}:${event.id}`;
        if (finalized.has(key)) return 'processed';
        if (ledger.has(key)) return 'in_progress';
        ledger.set(key, event);
        return 'claimed';
      },
      finalize: async (tenantId, eventId) => { finalized.add(`${tenantId}:${eventId}`); },
      release: async (tenantId, eventId) => { ledger.delete(`${tenantId}:${eventId}`); },
    };
    const claim = vi.spyOn(base.processedPaymentEvents, 'claim');
    const app = buildApp(base);
    const payload = JSON.stringify({
      id: 'evt_shared_account_acme', type: 'checkout.session.completed', livemode: true,
      data: { object: {
        id: 'cs_acme', customer: 'cus_acme', payment_intent: 'pi_acme', payment_status: 'paid',
        amount_total: 1000, currency: 'pln', customer_details: { email: 'buyer@example.com' },
        metadata: { tenantId: acme.id, productId: 'acme-published' },
      } },
    });
    const deliver = (tenantId: string, secret: string) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const digest = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
      return app.request(`/api/webhooks/stripe/${tenantId}`, {
        method: 'POST', headers: { 'stripe-signature': `t=${timestamp},v1=${digest}` }, body: payload,
      });
    };
    const expectIgnoredByStudio = async () => {
      const response = await deliver(studio.id, 'whsec_studio_endpoint');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, data: { received: true, processed: false } });
    };

    const wrongSecret = await deliver(studio.id, 'whsec_acme_endpoint');
    expect(wrongSecret.status).toBe(400);
    expect(await wrongSecret.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    if (foreignFirst) await expectIgnoredByStudio();
    const accepted = await deliver(acme.id, 'whsec_acme_endpoint');
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true, data: { received: true, processed: true } });
    await expectIgnoredByStudio();
    const duplicate = await deliver(acme.id, 'whsec_acme_endpoint');
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({ ok: true, data: { received: true, processed: false } });
    expect(orders).toMatchObject([{ tenantId: acme.id, status: 'paid', providerObjectIds: { checkoutSession: 'cs_acme', paymentIntent: 'pi_acme' } }]);
    expect(orders).toHaveLength(1);
    expect(members).toMatchObject([{ tenantId: acme.id, email: 'buyer@example.com' }]);
    expect(members).toHaveLength(1);
    expect([...ledger.values()]).toMatchObject([{ id: 'evt_shared_account_acme', tenantId: acme.id }]);
    expect(ledger.size).toBe(1);
    expect([...finalized]).toEqual([`${acme.id}:evt_shared_account_acme`]);
    expect(claim).toHaveBeenCalledTimes(2);
    for (const [tenantId] of claim.mock.calls) expect(tenantId).toBe(acme.id);
  });

  it('acknowledges an invoice naming another tenant without opening a transaction', async () => {
    const base = deps({ tenants: [acme] });
    const initialize = vi.spyOn(base.authPort, 'initialize');
    const claim = vi.spyOn(base.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(base.paymentTransaction, 'run');
    const warn = vi.spyOn(base.logger, 'warn');
    const app = buildApp({
      ...base,
      payment: {
        ...base.payment,
        verifyWebhookEvent: async () => ok({
          id: 'evt_foreign_invoice', type: 'invoice.paid', objectId: 'in-foreign',
          tenantIds: ['another-workspace'], checkoutSession: null,
          invoice: { subscriptionId: 'sub-foreign', paymentIntentId: null, periodEnd: null, amountCents: 1000, currency: 'USD' },
        }),
      },
    });
    const response = await app.request('/api/webhooks/stripe/t-acme', {
      method: 'POST', headers: { 'stripe-signature': 'test-signature' }, body: '{}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { received: true, processed: false } });
    expect(warn).toHaveBeenCalledExactlyOnceWith(`[stripe-webhook] ignored tenant=${acme.id} event=evt_foreign_invoice reason=foreign tenant`);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)(
    'returns HTTP 200 for metadata-free unknown %s',
    async (type) => {
      const base = deps({ tenants: [acme] });
      const transaction = vi.spyOn(base.paymentTransaction, 'run');
      const claim = vi.spyOn(base.processedPaymentEvents, 'claim');
      const app = buildApp({
        ...base,
        payment: {
          ...base.payment,
          verifyWebhookEvent: async () => ok({
            id: 'evt-unknown-subscription', type, objectId: 'sub-unknown',
            customerId: 'cus-unknown', checkoutSession: null,
            subscription: { id: 'sub-unknown', status: null, cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: null },
          }),
        },
      });
      const response = await app.request('/api/webhooks/stripe/t-acme', {
        method: 'POST', headers: { 'stripe-signature': 'test-signature' }, body: '{}',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, data: { received: true, processed: false } });
      expect(transaction).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
    },
  );

  it.each(['unknown', 'foreign-metadata', 'foreign-subscription', 'conflicting-subscription'] as const)(
    'handles a signed invoice with %s ownership before any Stripe API call',
    async (ownership) => {
      const base = deps({ tenants: [acme] });
      const initialize = vi.spyOn(base.authPort, 'initialize');
      const claim = vi.spyOn(base.processedPaymentEvents, 'claim');
      const transaction = vi.spyOn(base.paymentTransaction, 'run');
      const warn = vi.spyOn(base.logger, 'warn');
      const error = vi.spyOn(base.logger, 'error');
      const subscriptionId = ownership === 'foreign-subscription' || ownership === 'conflicting-subscription' ? 'sub-foreign' : 'sub-initial';
      const foreignOwner = vi.spyOn(base.stripeWebhookOwnership, 'hasForeignOwner')
        .mockImplementation(async (_tenantId, ids) => ids.subscription === 'sub-foreign');
      const resolve = vi.fn(async () => { throw new Error('Unexpected Stripe API credentials lookup'); });
      const clientFactory = vi.fn(() => { throw new Error('Unexpected Stripe API client'); });
      const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
        resolver: { resolve },
        clientFactory,
      }));
      const payload = JSON.stringify({
        id: 'evt_signed_initial', type: 'invoice.paid', livemode: true,
        data: { object: {
          id: 'in-initial', customer: 'cus-initial',
          parent: { subscription_details: { subscription: subscriptionId } },
          ...(ownership === 'foreign-metadata' ? { metadata: { tenantId: 't-other' } } : {}),
          ...(ownership === 'conflicting-subscription' ? { metadata: { tenantId: acme.id } } : {}),
          amount_paid: 1000, currency: 'usd', lines: { data: [] },
        } },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const digest = createHmac('sha256', 'plaintext').update(`${timestamp}.${payload}`).digest('hex');
      const signature = `t=${timestamp},v1=${digest}`;
      const response = await buildApp({ ...base, payment }).request('/api/webhooks/stripe/t-acme', {
        method: 'POST', headers: { 'stripe-signature': signature }, body: payload,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, data: { received: true, processed: false } });
      if (ownership === 'foreign-metadata' || ownership === 'foreign-subscription') expect(warn).toHaveBeenCalledExactlyOnceWith(`[stripe-webhook] ignored tenant=${acme.id} event=evt_signed_initial reason=foreign tenant`);
      else expect(warn).not.toHaveBeenCalled();
      if (ownership === 'conflicting-subscription') expect(error).toHaveBeenCalledExactlyOnceWith(`[stripe-webhook] ignored tenant=${acme.id} event=evt_signed_initial reason=ownership conflict`);
      else expect(error).not.toHaveBeenCalled();
      if (ownership === 'foreign-metadata') expect(foreignOwner).not.toHaveBeenCalled();
      else expect(foreignOwner).toHaveBeenCalledWith(acme.id, {
        customer: 'cus-initial', subscription: subscriptionId, invoice: 'in-initial',
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(clientFactory).not.toHaveBeenCalled();
      if (ownership !== 'unknown') {
        expect(initialize).toHaveBeenCalledTimes(1);
        expect(claim).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
      }
    },
  );

  it('rejects a stripe webhook for an unknown tenant without verifying or fulfilling it', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const verifyWebhookEvent = vi.fn();
    const base = deps({ tenants: [acme] });
    const app = buildApp({
      ...base,
      logger,
      payment: { ...base.payment, verifyWebhookEvent },
    } satisfies AppDeps);

    const response = await app.request('/api/webhooks/stripe/t-missing', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(verifyWebhookEvent).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      '[stripe-webhook] ignored tenant=t-missing status=unknown',
    );
  });

  it.each<[string, string | undefined]>([
    ['missing', undefined],
    ['invalid', 'bad-signature'],
  ])('rejects a stripe webhook with a %s signature', async (_label, signatureHeader) => {
    const verifyWebhookEvent = vi.fn(async () =>
      err(validation('Stripe webhook signature verification failed')));
    const base = deps({ tenants: [acme] });
    const app = buildApp({
      ...base,
      payment: { ...base.payment, verifyWebhookEvent },
    } satisfies AppDeps);
    const headers = signatureHeader === undefined ? {} : { 'stripe-signature': signatureHeader };

    const response = await app.request('/api/webhooks/stripe/t-acme', {
      method: 'POST',
      headers,
      body: '{}',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    expect(verifyWebhookEvent).toHaveBeenCalledWith({
      tenantId: 't-acme',
      mode: 'live',
      payloadRaw: '{}',
      signatureHeader: signatureHeader ?? '',
      webhookSecret: 'plaintext',
      admitProviderLookup: expect.any(Function),
    });
  });

  describe('a refused paid checkout delivery', () => {
    const payload = JSON.stringify({
      id: 'evt_refused_paid', type: 'checkout.session.completed', livemode: true,
      data: { object: {
        id: 'cs_refused_paid', customer: 'cus_refused', payment_intent: 'pi_refused', payment_status: 'paid',
        amount_total: 1000, currency: 'pln', customer_details: { email: 'buyer@example.com' },
        metadata: { tenantId: acme.id },
      } },
    });
    const signed = (secret: string) => {
      const timestamp = Math.floor(Date.now() / 1000);
      return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')}`;
    };
    const deliver = async (signatureHeader: string | undefined, configure: (base: AppDeps) => void = () => undefined) => {
      const base = deps({ tenants: [acme] });
      base.payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
        resolver: { resolve: async () => { throw new Error('Unexpected Stripe API lookup'); } },
        clientFactory: () => { throw new Error('Unexpected Stripe API client'); },
      }));
      base.tenantAccess = {
        ...base.tenantAccess,
        listStaffForTenant: async () => [{ userId: 'owner-1', email: 'owner@example.com', staffRole: 'owner', language: 'en' }],
      };
      configure(base);
      const record = vi.spyOn(base.paymentEventRejections, 'record');
      const resolve = vi.spyOn(base.paymentEventRejections, 'resolve');
      const enqueue = vi.spyOn(base.emailOutbox, 'enqueue');
      const error = vi.spyOn(base.logger, 'error');
      const response = await buildApp(base).request(`/api/webhooks/stripe/${acme.id}`, {
        method: 'POST', headers: signatureHeader === undefined ? {} : { 'stripe-signature': signatureHeader }, body: payload,
      });
      return { response, record, resolve, enqueue, error };
    };

    it('keeps the refusal for Stripe, records the event and queues the staff e-mail when the signature verifies', async () => {
      const { response, record, enqueue, error } = await deliver(signed('plaintext'));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Stripe checkout metadata is missing productId' } });
      expect(record).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({
        eventId: 'evt_refused_paid', checkoutSessionId: 'cs_refused_paid', reasonCode: 'validation',
      }));
      expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
        id: paymentEventRejectedOutboxId(acme.id, 'evt_refused_paid', 'owner@example.com'), to: 'owner@example.com',
        payload: expect.objectContaining({ kind: 'm2m-transactional' }), sourceApp: 'payment-event-rejections',
      }));
      expect(error).toHaveBeenCalledWith(`[payment-webhook-rejected] tenant=${acme.id} event=evt_refused_paid type=checkout.session.completed reason=validation`);
    });

    it('keeps the 500 for Stripe and records the event with the masked reason when processing throws', async () => {
      const { response, record, enqueue } = await deliver(signed('plaintext'), (base) => {
        base.processedPaymentEvents = {
          ...base.processedPaymentEvents,
          claim: async () => { throw new Error('connection reset while reading buyer@example.com'); },
        };
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(record).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({
        eventId: 'evt_refused_paid', reasonCode: 'internal', reasonMessage: 'Payment processing failed unexpectedly',
      }));
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(enqueue.mock.calls)).not.toContain('buyer@example.com');
    });

    it.each<[string, string | undefined]>([
      ['a missing signature header', undefined],
      ['a forged signature', `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`],
      ['a signature made with another secret', 'wrong-secret'],
    ])('records nothing and e-mails nobody for %s', async (_label, header) => {
      const { response, record, resolve, enqueue, error } = await deliver(header === 'wrong-secret' ? signed('whsec_someone_else') : header);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(record).not.toHaveBeenCalled();
      expect(resolve).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
      expect(error.mock.calls.flat().join('\n')).not.toContain('[payment-webhook-rejected]');
    });
  });

  it('acknowledges a verified stripe webhook for an ignored event type', async () => {
    const base = deps({ tenants: [acme] });
    const app = buildApp(base);

    const response = await app.request('/api/webhooks/stripe/t-acme', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { received: true, processed: false },
    });
  });

  it.each(['invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted'])(
    'acknowledges unknown %s and explicit foreign metadata with HTTP 200',
    async (type) => {
      const base = deps({ tenants: [acme] });
      const event = {
        id: 'evt_initial_subscription', type, objectId: type.startsWith('invoice.') ? 'in-initial' : 'sub-initial',
        livemode: true, checkoutSession: null,
        ...(type.startsWith('invoice.') ? {
          invoice: { subscriptionId: 'sub-initial', chargeId: null, paymentIntentId: null, amountCents: null, currency: null, periodEnd: null },
        } : {}),
      };
      for (const tenantIds of [[], [acme.id], ['t-other']]) {
        const warn = vi.fn();
        const claim = vi.spyOn(base.processedPaymentEvents, 'claim');
        const app = buildApp({
          ...base,
          logger: { ...base.logger, warn },
          payment: { ...base.payment, verifyWebhookEvent: async () => ok({ ...event, tenantIds }) },
        });
        const response = await app.request('/api/webhooks/stripe/t-acme', {
          method: 'POST', headers: { 'stripe-signature': 'test-signature' }, body: '{}',
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true, data: { received: true, processed: false } });
        if (tenantIds.includes('t-other')) {
          expect(warn).toHaveBeenCalledExactlyOnceWith(`[stripe-webhook] ignored tenant=${acme.id} event=${event.id} reason=foreign tenant`);
          expect(claim).not.toHaveBeenCalled();
        } else {
          expect(warn).not.toHaveBeenCalled();
        }
        claim.mockRestore();
      }
    },
  );

  it('rejects a stripe webhook for a suspended tenant without verifying or fulfilling it', async () => {
    const logger = { error: vi.fn(), warn: vi.fn() };
    const verifyWebhookEvent = vi.fn();
    const base = deps({ tenants: [{ ...acme, status: 'suspended' }] });
    const app = buildApp({
      ...base,
      logger,
      payment: { ...base.payment, verifyWebhookEvent },
    } satisfies AppDeps);

    const response = await app.request('/api/webhooks/stripe/t-acme', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    expect(verifyWebhookEvent).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      '[stripe-webhook] ignored tenant=t-acme status=suspended',
    );
  });

  it('asks stripe to retry while another worker holds the payment event lease', async () => {
    const base = deps({ tenants: [acme] });
    base.processedPaymentEvents.claim = async () => 'in_progress';
    const app = buildApp({
      ...base,
      payment: {
        ...base.payment,
        verifyWebhookEvent: async () => ok({
          livemode: true,
          id: 'evt_leased',
          type: 'checkout.session.completed',
          objectId: 'cs_leased',
          checkoutSession: {
            email: 'buyer@together.dev',
            subscriptionId: null,
            paymentIntentId: null,
            metadata: {
              tenantId: acme.id,
              productId: 'product-1',
              priceId: null,
              memberEmail: null,
              language: 'pl',
            },
          },
        }),
      },
    } satisfies AppDeps);

    const response = await app.request('/api/webhooks/stripe/t-acme', {
      method: 'POST',
      headers: { 'stripe-signature': 'test-signature' },
      body: '{}',
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });
  });

  it('captures checkout consent evidence, suppresses repeated DOI mail, and logs non-blocking failures', async () => {
    const definitionId = 'checkout-news';
    const attached = {
      ...product({ id: 'checkout-product', tenantId: acme.id, title: 'Checkout Product', published: true }),
      checkoutConsentDefinitionIds: [definitionId],
    };
    const secondAttached = {
      ...product({ id: 'checkout-product-2', tenantId: acme.id, title: 'Second Checkout Product', published: true }),
      checkoutConsentDefinitionIds: [definitionId],
    };
    const marketing = marketingDeps();
    await marketing.definitions.create(acme.id, {
      id: definitionId,
      tenantId: acme.id,
      key: 'checkout-news',
      kind: 'optional_marketing',
      channel: 'email',
      doubleOptIn: true,
      documentRef: { mode: 'url', url: 'https://acme.example/newsletter' },
      status: 'active',
      createdAt: '1998-07-12T00:00:00.000Z',
      updatedAt: '1998-07-12T00:00:00.000Z',
    }, {
      id: 'checkout-news-v1',
      tenantId: acme.id,
      definitionId,
      version: 1,
      label: 'Send me product news',
      documentVersionRef: { mode: 'url', url: 'https://acme.example/newsletter' },
      createdAt: '1998-07-12T00:00:00.000Z',
      createdBy: null,
    });
    const logger = { error: vi.fn(), warn: vi.fn() };
    const base = deps({ products: [attached, secondAttached], logger });
    const queued: string[] = [];
    let failEnqueue = false;
    const app = buildApp({
      ...base,
      marketing,
      tenantSecrets: {
        ...base.tenantSecrets,
        findByKey: async (tenantId, key) => ({
          id: `secret-${key}`,
          tenantId,
          key,
          ciphertext: 'ciphertext',
          iv: 'iv',
          authTag: 'auth-tag',
          maskedPreview: '••••text',
          updatedAt: '1998-07-12T00:00:00.000Z',
        }),
      },
      emailOutbox: {
        ...base.emailOutbox,
        enqueue: async (message) => {
          if (failEnqueue) return err(internal('outbox unavailable'));
          queued.push(message.to);
          return ok({ id: message.id });
        },
      },
      devEndpoints: { simulatedPayments: true, exposeMagicLinks: false },
      authTrustedProxyHeader: 'x-forwarded-for',
    });
    const checkoutBody = (email: string, productId = attached.id) => ({
        email,
        productId,
        termsAccepted: true,
        marketingConsentDefinitionIds: [definitionId],
    });
    const headers = {
      'content-type': 'application/json',
      host: 'acme.localhost:48730',
      'user-agent': 'Checkout Browser/1.0',
      'x-forwarded-for': '203.0.113.8',
    };
    const startCheckout = (email: string) => app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers,
      body: JSON.stringify(checkoutBody(email)),
    });
    const fulfillCheckout = (email: string, productId = attached.id) =>
      purchase(app, headers, checkoutBody(email, productId));

    expect((await startCheckout('buyer@together.dev')).status).toBe(200);
    expect(queued).toEqual([]);
    expect(await marketing.marketingConsents.listByEmail(acme.id, 'buyer@together.dev')).toEqual([]);

    expect((await fulfillCheckout('buyer@together.dev')).status).toBe(200);
    expect((await fulfillCheckout('buyer@together.dev', secondAttached.id)).status).toBe(200);
    expect(queued).toEqual(['buyer@together.dev']);
    expect(await marketing.marketingConsents.listByEmail(acme.id, 'buyer@together.dev')).toMatchObject([{
      evidence: {
        ip: '203.0.113.8',
        userAgent: 'Checkout Browser/1.0',
        proofRef: expect.stringContaining('product:checkout-product;order:'),
      },
    }]);

    failEnqueue = true;
    expect((await fulfillCheckout('failure@together.dev')).status).toBe(200);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[checkout-consent] tenant=t-acme'));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('outbox unavailable'));
  });
});

describe('tenant-host magic links on checkout', () => {
  it.each(SURFACE_SCENARIOS)('builds the post-purchase sign-in link on the member surface with $name', async (scenario) => {
    const { app, captured } = capturingApp({ surfaces: scenario });
    const response = await purchase(app, { host: surfaceHostIn(scenario, 'checkout') }, { email: 'buyer@together.dev', productId: 'acme-published', language: 'en' });
    expect(response.status).toBe(200);
    expect(captured.request?.baseUrl).toBe(surfaceOriginIn(scenario, 'member'));
  });

  it('builds the verify link on the requesting tenant subdomain', async () => {
    const { app, captured } = capturingApp();

    const response = await purchase(
      app,
      { host: 'acme.localhost:48730' },
      { email: 'buyer@together.dev', productId: 'acme-published', language: 'en' },
    );
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(captured.request?.baseUrl).toBe('http://acme.localhost:48730');
    expect(captured.request?.callbackURL).toBe('http://acme.localhost:48730');
    expect(captured.request?.tenantId).toBe(acme.id);
    expect(captured.request?.language).toBe('en');
    const parsed = z.object({ data: z.object({ magicLink: z.object({ url: z.string() }) }) }).parse(body);
    expect(parsed.data.magicLink.url).toBe('http://acme.localhost:48730/magic/verify?token=tok');
    expect(new URL(parsed.data.magicLink.url).host).toBe('acme.localhost:48730');
  });

  it('uses the tenant origin when the tenant comes from the x-tenant header', async () => {
    const { app, captured } = capturingApp();

    const response = await purchase(
      app,
      { host: 'localhost:48730', [TENANT_HEADER]: 'globex' },
      { email: 'buyer@together.dev', productId: 'globex-published' },
    );

    expect(response.status).toBe(200);
    expect(captured.request?.baseUrl).toBe('http://globex.localhost:48730');
    expect(captured.request?.tenantId).toBe(globex.id);
    expect(captured.request?.language).toBe('en');
  });
});

describe('tenant-host magic links on login', () => {
  it('sets the platform origin from the configured platform host', async () => {
    const { app, captured } = capturingApp();

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://localhost:48730',
        host: 'start.localhost:48730',
        [MAGIC_LINK_LANGUAGE_HEADER]: 'en',
      },
      body: JSON.stringify({ email: 'new@together.dev', callbackURL: 'http://start.localhost:48730/' }),
    });

    expect(captured.context?.context).toMatchObject({
      language: 'en',
      mode: 'email',
      baseUrl: 'http://start.localhost:48730',
    });
    expect(captured.context?.context.tenantId).toBeUndefined();
    expect(captured.context?.context.tenantName).toBeUndefined();
  });

  it('sets the tenant name, language and host from the subdomain request', async () => {
    const { app, captured } = capturingApp();

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://localhost:48730',
        host: 'acme.localhost:48730',
        [MAGIC_LINK_LANGUAGE_HEADER]: 'en',
      },
      body: JSON.stringify({ email: 'login@together.dev', callbackURL: 'http://acme.localhost:48730/my' }),
    });

    expect(captured.context?.email).toBe('login@together.dev');
    expect(captured.context?.context).toMatchObject({
      tenantName: 'Acme',
      language: 'en',
      mode: 'email',
      baseUrl: 'http://acme.localhost:48730',
    });
  });

  it('keeps the stored member preference ahead of the requested UI language', async () => {
    const { app, captured } = capturingApp({
      members: [{
        id: 'member-login', tenantId: acme.id, userId: 'user-login', email: 'login@together.dev',
        displayName: 'Login', language: 'pl', tags: [], marketingConsents: {}, externalCustomerIds: {},
        createdAt: '1998-07-12T00:00:00.000Z', deletedAt: null, bannedAt: null, bannedReason: null,
        bannedByUserId: null, dmOptOutAt: null,
      }],
    });

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://localhost:48730',
        host: 'acme.localhost:48730',
        [MAGIC_LINK_LANGUAGE_HEADER]: 'en',
      },
      body: JSON.stringify({ email: 'login@together.dev', callbackURL: 'http://acme.localhost:48730/my' }),
    });

    expect(captured.context?.context).toMatchObject({ tenantId: acme.id, language: 'pl' });
  });

  it('falls back to English and the base host on the bare domain', async () => {
    const { app, captured } = capturingApp();

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'localhost:48730' },
      body: JSON.stringify({ email: 'login@together.dev', callbackURL: 'http://localhost:48730/my' }),
    });

    expect(captured.context?.context).toMatchObject({
      language: 'en',
      baseUrl: 'http://localhost:48730',
    });
    expect(captured.context?.context.tenantId).toBeUndefined();
    expect(captured.context?.context.tenantName).toBeUndefined();
  });
});

describe('tenant-host email verification', () => {
  it('attaches tenant context to reset and verification mail for an existing member', async () => {
    const email = 'auth-context@together.dev';
    const { app, captured } = capturingApp({
      members: [{
        id: 'member-auth-context', tenantId: acme.id, userId: 'user-auth-context', email,
        displayName: 'Auth context', language: 'en', tags: [], marketingConsents: {}, externalCustomerIds: {},
        createdAt: '1998-07-12T00:00:00.000Z', deletedAt: null, bannedAt: null, bannedReason: null,
        bannedByUserId: null, dmOptOutAt: null,
      }],
    });
    const request = (path: string) => app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'acme.localhost:48730' },
      body: JSON.stringify({ email }),
    });

    await request(BETTER_AUTH_PASSWORD_RESET_PATH);
    await request(BETTER_AUTH_EMAIL_VERIFICATION_PATH);

    expect(captured.resetContext?.context.tenantId).toBe(acme.id);
    expect(captured.verificationContext?.context.tenantId).toBe(acme.id);
  });

  it.each([BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_EMAIL_VERIFICATION_PATH])(
    'rebases %s delivery to the requesting host',
    async (path) => {
      const { app, captured } = capturingApp();

      await app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', origin: 'http://localhost:48730',
          host: 'acme.localhost:48730',
          [MAGIC_LINK_LANGUAGE_HEADER]: 'en',
        },
        body: JSON.stringify({ email: 'account@together.dev' }),
      });

      expect(captured.verificationContext).toEqual({
        email: 'account@together.dev',
        context: { language: 'en', baseUrl: 'http://acme.localhost:48730' },
      });
    },
  );

  it.each([BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_EMAIL_VERIFICATION_PATH])(
    'rebases %s delivery to a verified custom domain',
    async (path) => {
      const { app, captured } = capturingApp({
        domains: [tenantDomainFixture({
          id: 'domain-acme',
          tenantId: acme.id,
          domain: 'learn.acme.example',
          kind: 'custom',
          verified: true,
        })],
      });

      await app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', origin: 'http://localhost:48730',
          host: 'learn.acme.example',
          'x-forwarded-proto': 'https',
          [MAGIC_LINK_LANGUAGE_HEADER]: 'en',
        },
        body: JSON.stringify({ email: 'custom-domain@together.dev' }),
      });

      expect(captured.verificationContext).toEqual({
        email: 'custom-domain@together.dev',
        context: { language: 'en', baseUrl: 'https://learn.acme.example' },
      });
    },
  );

  it.each([BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_EMAIL_VERIFICATION_PATH])(
    'uses the tenant origin for %s delivery with tenant-header routing',
    async (path) => {
      const { app, captured } = capturingApp();

      await app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', origin: 'http://localhost:48730',
          host: 'localhost:48730',
          [TENANT_HEADER]: 'globex',
        },
        body: JSON.stringify({ email: 'tenant-header@together.dev' }),
      });

      expect(captured.verificationContext).toEqual({
        email: 'tenant-header@together.dev',
        context: { language: 'en', baseUrl: 'http://globex.localhost:48730' },
      });
    },
  );
});

describe('auth link host trust', () => {
  const attackerHeaders = {
    'content-type': 'application/json',
    host: 'attacker.example',
    'x-forwarded-proto': 'https',
    origin: 'http://acme.localhost:48730',
  };

  it.each([BETTER_AUTH_MAGIC_LINK_PATH, BETTER_AUTH_PASSWORD_RESET_PATH, BETTER_AUTH_SIGN_UP_PATH, BETTER_AUTH_EMAIL_VERIFICATION_PATH])(
    'rejects %s on an untrusted host before installing delivery context',
    async (path) => {
      for (const host of ['attacker.example', 'missing.localhost:48730']) {
        const { app, captured } = capturingApp();
        const response = await app.request(path, {
          method: 'POST',
          headers: { ...attackerHeaders, host },
          body: JSON.stringify({ email: 'account@together.dev' }),
        });

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } });
        expect(captured.context).toBeNull();
        expect(captured.resetContext).toBeNull();
        expect(captured.verificationContext).toBeNull();
      }
    },
  );

  it('uses the tenant origin for reset fallback with tenant-header routing', async () => {
    const { app, captured } = capturingApp();

    await app.request(BETTER_AUTH_PASSWORD_RESET_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: 'http://localhost:48730',
        host: 'localhost:48730',
        [TENANT_HEADER]: 'globex',
      },
      body: JSON.stringify({ email: 'login@together.dev' }),
    });

    expect(captured.resetContext?.context.baseUrl).toBe('http://globex.localhost:48730');
  });

  it('still builds the reset base on the requesting tenant subdomain', async () => {
    const { app, captured } = capturingApp();

    await app.request(BETTER_AUTH_PASSWORD_RESET_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'acme.localhost:48730' },
      body: JSON.stringify({ email: 'login@together.dev' }),
    });

    expect(captured.resetContext?.context.baseUrl).toBe('http://acme.localhost:48730');
  });

  it('keeps the scheme and port of the seeded subdomain domain row', async () => {
    const { app, captured } = capturingApp({
      domains: [
        tenantDomainFixture({ id: 'domain-acme', tenantId: acme.id, domain: 'acme.localhost', kind: 'subdomain', verified: true }),
      ],
    });

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'acme.localhost:48730' },
      body: JSON.stringify({ email: 'login@together.dev' }),
    });

    expect(captured.context?.context.baseUrl).toBe('http://acme.localhost:48730');
  });

  it('builds the magic-link base on a verified custom domain over HTTPS', async () => {
    const { app, captured } = capturingApp({
      domains: [
        tenantDomainFixture({ id: 'domain-learn', tenantId: acme.id, domain: 'learn.acme.example', kind: 'custom', verified: true }),
      ],
    });

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'learn.acme.example' },
      body: JSON.stringify({ email: 'login@together.dev' }),
    });

    expect(captured.context?.context.baseUrl).toBe('https://learn.acme.example');
  });

  it.each(SURFACE_SCENARIOS)('keeps sign-in links on a member or Studio host and answers 404 on a public host with $name', async (scenario) => {
    const accountHosts = new Set([surfaceHostIn(scenario, 'member'), surfaceHostIn(scenario, 'studio')]);
    for (const [requested, expected] of [['member', 'member'], ['studio', 'studio'], ['checkout', 'member'], ['storefront', 'member']] as const) {
      const { app, captured } = capturingApp({ surfaces: scenario });
      const response = await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: surfaceOriginIn(scenario, requested), host: surfaceHostIn(scenario, requested) },
        body: JSON.stringify({ email: 'login@together.dev' }),
      });
      if (accountHosts.has(surfaceHostIn(scenario, requested))) {
        expect(captured.context?.context.baseUrl).toBe(surfaceOriginIn(scenario, expected));
      } else {
        expect(response.status).toBe(404);
        expect(captured.context).toBeNull();
      }
    }
  });

  it.each([BETTER_AUTH_MAGIC_LINK_PATH, BETTER_AUTH_PASSWORD_RESET_PATH])(
    'uses the canonical origin for %s without a tenant request host',
    async (path) => {
      const { app, captured } = capturingApp({
        domains: [tenantDomainFixture({
          id: 'domain-canonical', tenantId: globex.id, domain: 'courses.example.org', verified: true,
        })],
      });
      await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'localhost:48730', [TENANT_HEADER]: 'globex' },
        body: JSON.stringify({ email: 'login@together.dev' }),
      });
      const baseUrl = path === BETTER_AUTH_MAGIC_LINK_PATH
        ? captured.context?.context.baseUrl
        : captured.resetContext?.context.baseUrl;
      expect(baseUrl).toBe('https://courses.example.org');
    },
  );

  it('leaves no delivery-context residue when Better Auth rejects the request', async () => {
    const contexts = new Map<string, DeliveryContext>();
    const base = deps();
    const app = buildApp({
      ...base,
      auth: {
        ...base.auth,
        setMagicLinkDeliveryContext: (email, context) => { contexts.set(email, context); },
        clearMagicLinkDeliveryContext: (email) => { contexts.delete(email); },
      },
    });

    const response = await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'acme.localhost:48730' },
      body: JSON.stringify({ email: 'login@together.dev' }),
    });

    expect(response.status).toBe(404);
    expect(contexts.size).toBe(0);
  });

  it('rejects an over-long e-mail without resolving delivery context after the origin check', async () => {
    const base = deps();
    let resolvedTenants = 0;
    const app = buildApp({
      ...base,
      tenants: {
        ...base.tenants,
        findBySlug: async (slug) => {
          resolvedTenants += 1;
          return base.tenants.findBySlug(slug);
        },
      },
    });

    await app.request(BETTER_AUTH_MAGIC_LINK_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:48730', host: 'acme.localhost:48730' },
      body: JSON.stringify({ email: `${'a'.repeat(250)}@together.dev` }),
    });

    expect(resolvedTenants).toBe(2);
  });
});

describe('scheduler operator routes', () => {
  it('requires the operator secret and returns global totals with the per-tenant detail', async () => {
    const marketing = marketingDeps();
    await marketing.runs.start({
      id: 'run-global',
      kind: 'outbox_dispatch',
      trigger: 'cron',
      startedAt: '1998-07-26T10:00:00.000Z',
      finishedAt: null,
      durationMs: null,
      status: 'running',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false,
      },
      createdAt: '1998-07-26T10:00:00.000Z',
    });
    await marketing.runs.finalize('run-global', {
      finishedAt: '1998-07-26T10:00:01.000Z',
      durationMs: 1000,
      status: 'completed',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 0, sendsAttempted: 4, sent: 3, failed: 1, skipped: 0, reEnqueued: false,
      },
      tenants: [{
        id: 'run-global-tenant-acme',
        runId: 'run-global',
        tenantId: 't-acme',
        campaignsTouched: 0,
        batchSize: 4,
        sent: 3,
        failed: 1,
        skipped: 0,
        budgetComputed: 25,
        budgetUsed: 4,
        errors: ['SES rejected'],
        createdAt: '1998-07-26T10:00:01.000Z',
      }],
    });
    const app = marketingApp(marketing);

    expect((await app.request(API_PATHS.globalSchedulerRuns)).status).toBe(401);
    const response = await app.request(`${API_PATHS.globalSchedulerRuns}?kind=outbox_dispatch`, {
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-marketing-cron-secret' },
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      data: { runs: [{ id: 'run-global', totals: { sent: 3, failed: 1 } }] },
    });

    const detailResponse = await app.request(
      API_PATHS.globalSchedulerRun.replace(':id', 'run-global'),
      { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-marketing-cron-secret' } },
    );
    const detailBody: unknown = await detailResponse.json();

    expect(detailResponse.status).toBe(200);
    expect(detailBody).toMatchObject({
      data: {
        run: { id: 'run-global', totals: { sent: 3, failed: 1 } },
        tenants: [{ tenantId: 't-acme', budgetUsed: 4, errors: ['SES rejected'] }],
      },
    });
  });
});

describe('impersonation HTTP surface', () => {
  const headers = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json' };

  const impersonatingApp = (extraOverrides: Partial<AppDeps> = {}) => {
    const sessions = new Map<string, ImpersonationSession & { tokenHash: string }>();
    const audit: TenantAuditEventInput[] = [];
    const overrides: Partial<AppDeps> = {
      ...extraOverrides,
      impersonations: {
        open: async (tenantId, session, tokenHash, appendAudit) => {
          const superseded = [...sessions.values()].filter(
            (candidate) => candidate.tenantId === tenantId
              && candidate.actorSessionId === session.actorSessionId
              && candidate.endedAt === null,
          );
          for (const previous of superseded) {
            sessions.set(previous.id, { ...previous, endedAt: session.createdAt });
          }
          sessions.set(session.id, { ...session, tenantId, tokenHash });
          audit.push(...appendAudit(
            superseded.map((previous) => ({ ...previous, endedAt: session.createdAt })),
          ));
        },
        findById: async (tenantId, id) => {
          const found = sessions.get(id);
          return found !== undefined && found.tenantId === tenantId ? found : null;
        },
        end: async (tenantId, id, endedAt, appendAudit) => {
          const found = sessions.get(id);
          if (found === undefined || found.tenantId !== tenantId || found.endedAt !== null) {
            return null;
          }
          const ended = { ...found, endedAt };
          sessions.set(id, ended);
          audit.push(appendAudit(ended));
          return ended;
        },
        endLapsed: async () => 0,
        listLapsedTenantIds: async () => [],
      },
      auditEvents: {
        list: async () => ({
          events: [...audit].reverse().map((event) => ({ ...event, subjectLabel: 'User', relatedMemberId: event.relatedMemberId ?? null, relatedLabel: null })),
          nextCursor: null,
        }),
        record: async () => undefined,
      },
    };
    return { app: scopedApp('owner', { overrides }), audit };
  };

  const cookieOf = (response: Response): string =>
    (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  it('blocks both KSeF preview reads just like issuing and sending while impersonating', async () => {
    const findById = vi.fn(async () => null);
    const { app } = impersonatingApp({ orderDetails: { findById } });
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST', headers, body: JSON.stringify({ memberId: 'member-1' }),
    });
    expect(started.status).toBe(200);
    const cookie = cookieOf(started);
    for (const [path, method] of [[API_PATHS.invoiceIssue, 'POST'], [API_PATHS.invoiceSend, 'POST'], [API_PATHS.invoicePreview, 'GET'], [API_PATHS.invoicePreviewPdf, 'GET']] as const) {
      const response = await app.request(path.replace(':orderId', 'preview-order'), { method, headers: { ...headers, cookie } });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
    }
    expect(findById).not.toHaveBeenCalled();
  });

  it('refuses to prove a password or delete a passkey of the impersonated member', async () => {
    const handler = vi.fn(async () => new Response(null, { status: 200 }));
    const { app } = impersonatingApp({ auth: { ...deps().auth, handler } });
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST', headers, body: JSON.stringify({ memberId: 'member-1' }),
    });
    expect(started.status).toBe(200);
    const impersonated = { ...headers, cookie: cookieOf(started) };
    for (const [path, body] of [
      [BETTER_AUTH_VERIFY_PASSWORD_PATH, { password: 'member-password' }],
      [BETTER_AUTH_DELETE_PASSKEY_PATH, { id: 'former-domain-passkey' }],
    ] as const) {
      const response = await app.request(path, { method: 'POST', headers: impersonated, body: JSON.stringify(body) });
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns only member settings while impersonating, never the staff projection', async () => {
    const base = deps();
    const { app } = impersonatingApp({ tenants: { ...base.tenants, findSettings: async () => completeSettings } });
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST', headers, body: JSON.stringify({ memberId: 'member-1' }),
    });
    expect(started.status).toBe(200);
    const impersonated = { ...headers, cookie: cookieOf(started) };
    const member = await app.request(API_PATHS.memberSettings, { headers: impersonated });
    expect(member.status).toBe(200);
    expect(await member.json()).toEqual({ ok: true, data: memberSettingsProjection });
    const staff = await app.request(API_PATHS.tenantSettings, { headers: impersonated });
    expect(staff.status).toBe(403);
    expect(await staff.json()).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
  });

  it('opens a read-only member view and blocks every write and direct message', async () => {
    const accountSecurityRead = vi.fn(async () => ({ hasPassword: true, twoFactorEnabled: true }));
    const { app, audit } = impersonatingApp({ accountSecurity: { read: accountSecurityRead } });

    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: 'support ticket 42' }),
    });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({
      data: { impersonation: { subjectMemberId: 'member-1' } },
    });
    const cookie = cookieOf(started);
    expect(cookie.startsWith(`${impersonationCookieName(false)}=`)).toBe(true);
    expect(started.headers.get('set-cookie')).toContain('HttpOnly');

    const impersonated = { ...headers, cookie };

    const me = await app.request(API_PATHS.me, { headers: impersonated });
    expect(await me.json()).toMatchObject({
      data: {
        hasPassword: false,
        twoFactorEnabled: false,
        tenant: { memberId: 'member-1', staffRole: null },
        impersonation: { subjectMemberId: 'member-1' },
      },
    });
    expect(accountSecurityRead).not.toHaveBeenCalled();

    const write = await app.request(API_PATHS.postsCreate, {
      method: 'POST',
      headers: impersonated,
      body: JSON.stringify({ contextKind: 'space', contextId: 'space-1', body: 'hello' }),
    });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ error: { code: 'impersonation_read_only' } });

    const messages = await app.request(API_PATHS.messagesList, { headers: impersonated });
    expect(messages.status).toBe(403);
    expect(await messages.json()).toMatchObject({ error: { code: 'impersonation_read_only' } });

    const audits = await app.request(API_PATHS.tenantAuditEvents, { headers: impersonated });
    expect(audits.status).toBe(403);
    expect(await audits.json()).toMatchObject({ error: { code: 'impersonation_read_only' } });

    const dataExport = await app.request(API_PATHS.memberDataExport, { headers: impersonated });
    expect(dataExport.status).toBe(403);
    expect(await dataExport.json()).toMatchObject({ error: { code: 'impersonation_read_only' } });

    const stopped = await app.request(API_PATHS.impersonationStop, {
      method: 'POST',
      headers: impersonated,
    });
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({ data: { ended: true } });
    expect(audit.map((event) => event.kind)).toEqual([
      'impersonation_started',
      'impersonation_ended',
    ]);

    const afterExit = await app.request(API_PATHS.me, { headers: impersonated });
    expect(await afterExit.json()).toMatchObject({
      data: { tenant: { staffRole: 'owner' }, impersonation: null },
    });
  });

  it('refuses the owner change proposal routes while the owner views as a member', async () => {
    const store = createChangeProposalStoreFake();
    const list = vi.spyOn(store.repository, 'list');
    const findById = vi.spyOn(store.repository, 'findById');
    const transition = vi.spyOn(store.repository, 'transition');
    const findGroup = vi.spyOn(store.groups, 'findById');
    const transitionGroup = vi.spyOn(store.groups, 'transition');
    const { app } = impersonatingApp({ changeProposals: store.repository, changeProposalEvents: store.events, changeProposalGroups: store.groups });
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST', headers, body: JSON.stringify({ memberId: 'member-1' }),
    });
    expect(started.status).toBe(200);
    const impersonated = { ...headers, cookie: cookieOf(started) };
    for (const [method, path] of [
      ['GET', API_PATHS.changeProposals],
      ['GET', API_PATHS.changeProposal.replace(':id', 'proposal-1')],
      ['POST', API_PATHS.changeProposalReject.replace(':id', 'proposal-1')],
      ['POST', API_PATHS.changeProposalApprove.replace(':id', 'proposal-1')],
      ['GET', API_PATHS.changeProposalGroup.replace(':id', 'group-1')],
      ['POST', API_PATHS.changeProposalGroupApprove.replace(':id', 'group-1')],
      ['POST', API_PATHS.changeProposalGroupReject.replace(':id', 'group-1')],
    ] as const) {
      const body = path.endsWith('/groups/group-1/approve') ? { itemIds: ['proposal-1'] } : {};
      const response = await app.request(path, { method, headers: impersonated, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json(), `${method} ${path}`).toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
    }
    expect(list).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
    expect(findGroup).not.toHaveBeenCalled();
    expect(transitionGroup).not.toHaveBeenCalled();
  });

  it('withholds the parcel locker map token from the member view of an impersonating owner', async () => {
    const base = deps();
    const { app } = impersonatingApp({ tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, inpostGeowidgetToken: 'public-map-token' };
    } } });
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: 'support ticket 42' }),
    });
    expect(started.status).toBe(200);
    const config = await app.request(API_PATHS.publicPaymentConfig, { headers: { ...headers, cookie: cookieOf(started) } });
    expect(await config.json()).toMatchObject({ ok: true, data: { canTest: false, testEnabled: false, inpostGeowidgetToken: null, inpostGeowidgetWithheld: true } });
  });

  it('takes the __Host- prefix once cookies are secure', async () => {
    const { app } = impersonatingApp({ secureCookies: true });

    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: null }),
    });

    const setCookie = started.headers.get('set-cookie') ?? '';
    expect(setCookie.startsWith('__Host-together_impersonation=')).toBe(true);
    expect(setCookie).toContain('Secure');
    const me = await app.request(API_PATHS.me, { headers: { ...headers, cookie: cookieOf(started) } });
    expect(await me.json()).toMatchObject({
      data: { impersonation: { subjectMemberId: 'member-1' } },
    });
  });

  it('plays a lesson with the subject entitlements, not the operator staff bypass', async () => {
    const paidLesson: CourseLesson = {
      id: 'lesson-paid',
      tenantId: acme.id,
      name: 'Paid lesson',
      isPreview: false,
      contents: [{ type: 'html', html: '<p>paid</p>' }],
      legacyId: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const paidCourse: Course = {
      id: 'course-paid',
      tenantId: acme.id,
      name: 'Paid course',
      description: '',
      imageUrl: null,
      moduleOrder: ['module-paid'],
      publiclyVisible: false,
      legacyId: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const paidModule: CourseModule = {
      id: 'module-paid',
      tenantId: acme.id,
      courseIds: [paidCourse.id],
      title: 'Paid module',
      prefix: null,
      name: 'Paid module',
      chapters: [{
        id: 'chapter-paid',
        name: 'Paid chapter',
        contents: [{ id: 'content-paid', name: paidLesson.name, lessonId: paidLesson.id }],
      }],
      legacyId: null,
      createdAt: '1998-07-12T00:00:00.000Z',
    };
    const base = deps({ lessons: [paidLesson] });
    const { app } = impersonatingApp({
      lessons: base.lessons,
      courses: { ...base.courses, list: async () => [paidCourse] },
      modules: { ...base.modules, list: async () => [paidModule] },
    });
    const lessonPath = API_PATHS.studentLesson.replace(':lessonId', paidLesson.id);

    const asOperator = await app.request(lessonPath, { headers });
    expect(asOperator.status).toBe(200);

    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: null }),
    });
    const asSubject = await app.request(lessonPath, {
      headers: { ...headers, cookie: cookieOf(started) },
    });

    expect(asSubject.status).toBe(403);
    expect(await asSubject.json()).toMatchObject({ error: { code: 'forbidden' } });
  });

  const everyOptionalRoute = {
    devEndpoints: { simulatedPayments: true, exposeMagicLinks: true },
    platformReset: {
      environment: 'staging',
      ownerEmails: [],
      productionDatabaseFingerprint: null,
      dataReset: { run: async () => ({ wiped: [] }) },
      audit: { record: async () => undefined },
    },
  } satisfies Partial<AppDeps>;

  it('registers every conditional route when its switch is on', () => {
    const { app } = impersonatingApp(everyOptionalRoute);
    expect(app.routes.map(routeLabel)).toEqual(expect.arrayContaining(ROUTES_REGISTERED_ONLY_WHEN_ENABLED.map(routeLabel)));
  });

  it('registers all-method API handlers only at the named mounts, with and without the conditional routes', () => {
    for (const app of [buildApp(deps()), impersonatingApp(everyOptionalRoute).app]) {
      const allMethodPaths = new Set(app.routes.filter((route) => route.method === 'ALL' && route.path.startsWith('/api/')).map((route) => route.path));
      expect([...allMethodPaths].sort()).toEqual([...ALL_METHOD_API_MOUNTS].sort());
    }
  });

  it('runs the shared guard before every mutating route that relies on it and hides dormant activation', async () => {
    const { app } = impersonatingApp(everyOptionalRoute);
    const { app: enabledApp } = impersonatingApp({
      ...everyOptionalRoute,
      signInClientActivation: deps({ oidcProvider: 'enabled' }).signInClientActivation,
    });
    const impersonatedHeaders = async (target: typeof app) => {
      const started = await target.request(API_PATHS.impersonationStart, {
        method: 'POST',
        headers,
        body: JSON.stringify({ memberId: 'member-1', reason: null }),
      });
      expect(started.status).toBe(200);
      const cookie = cookieOf(started);
      expect(cookie).toContain(impersonationCookieName(false));
      return { ...headers, cookie };
    };
    const impersonated = await impersonatedHeaders(app);
    const impersonatedWithProvider = await impersonatedHeaders(enabledApp);
    const oauth2CredentialRoutes = [OAUTH2_ROUTES.token, OAUTH2_ROUTES.userinfoPost];
    const oauth2Consent = OAUTH2_ROUTES.consentDecision;
    const mutations = collectRuntimeRoutes().filter(
      (route) => !['GET', 'HEAD', 'OPTIONS'].includes(route.method)
        && route.path !== API_PATHS.impersonationStop
        && !oauth2CredentialRoutes.some(({ method, path }) => route.method === method && route.path === path)
        && !(route.method === oauth2Consent.method && route.path === oauth2Consent.path),
    );

    for (const route of activationRoutes) {
      const path = route.path.replaceAll(/:[^/]+/g, 'x');
      const response = await app.request(path, { method: route.method, headers: impersonated });
      expect(response.status, `${route.method} ${path}`).toBe(404);
      expect(await response.json(), `${route.method} ${path}`).toEqual(dormantActivationError);
    }

    expect(mutations.length).toBeGreaterThan(100);
    const activationMutations = activationRoutes.filter(({ method }) => !['GET', 'HEAD', 'OPTIONS'].includes(method));
    expect(mutations.map(routeLabel)).toEqual(expect.arrayContaining(activationMutations.map(routeLabel)));
    for (const route of mutations) {
      const path = route.path.replaceAll(/:[^/]+/g, 'x').replaceAll('*', 'x');
      const activation = activationRouteLabels.has(routeLabel(route));
      const target = activation ? enabledApp : app;
      const actorHeaders = activation ? impersonatedWithProvider : impersonated;
      const requestHeaders = [API_PATHS.operatorTenantProvision, API_PATHS.operatorErasureBackfill, API_PATHS.operatorOrganizationCreate, API_PATHS.operatorOrganizationLimits].some((operatorPath) => operatorPath === route.path)
        ? { ...actorHeaders, [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' }
        : actorHeaders;
      const response = await target.request(path, { method: route.method, headers: requestHeaders });
      if (path.startsWith('/api/platform/sign-in-clients/')) {
        expect(response.status, `${route.method} ${path}`).toBe(404);
        expect(await response.json(), `${route.method} ${path}`).toEqual(dormantActivationError);
        continue;
      }
      expect(response.status, `${route.method} ${path}`).toBe(403);
      expect(await response.json(), `${route.method} ${path}`).toMatchObject({
        error: { code: 'impersonation_read_only' },
      });
    }
  });

  it('lets the operator sign out and closes the view on the way', async () => {
    const { app, audit } = impersonatingApp();
    const started = await app.request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: null }),
    });

    const signedOut = await app.request(BETTER_AUTH_SIGN_OUT_PATH, {
      method: 'POST',
      headers: { ...headers, cookie: cookieOf(started) },
    });

    expect(signedOut.status).not.toBe(403);
    expect(signedOut.headers.get('set-cookie')).toContain(`${impersonationCookieName(false)}=;`);
    expect(audit.map((event) => event.kind)).toEqual([
      'impersonation_started',
      'impersonation_ended',
    ]);
  });

  it('ignores a forged impersonation cookie and keeps the staff session', async () => {
    const { app } = impersonatingApp();
    const forged = { ...headers, cookie: `${impersonationCookieName(false)}=forged` };

    const me = await app.request(API_PATHS.me, { headers: forged });
    expect(await me.json()).toMatchObject({ data: { tenant: { staffRole: 'owner' }, impersonation: null } });
  });

  it('refuses to open a member view for a member session', async () => {
    const response = await scopedApp('member').request(API_PATHS.impersonationStart, {
      method: 'POST',
      headers,
      body: JSON.stringify({ memberId: 'member-1', reason: null }),
    });
    expect(response.status).toBe(403);
  });
});

describe('content history HTTP surface', () => {
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };

  const historyCourse: Course = {
    id: 'course-1',
    tenantId: acme.id,
    name: 'Current name',
    description: 'Current copy',
    imageUrl: null,
    moduleOrder: [],
    publiclyVisible: false,
    legacyId: null,
    createdAt: '1998-07-12T00:00:00.000Z',
  };

  const storedVersion: StoredEntityVersion = {
    id: 'version-1',
    entityKind: 'course',
    entityId: historyCourse.id,
    ordinal: 2,
    schemaVersion: 4,
    payload: { ...historyCourse, name: 'Older name' },
    createdAt: '1998-07-13T00:00:00.000Z',
    createdBy: 'user-1',
  };

  const historyApp = () => {
    const saved: Course[] = [];
    const recorded: TenantAuditEventInput[] = [];
    const base = deps();
    const courses: AppDeps['courses'] = {
      ...base.courses,
      findById: async (_tenantId, id) => (id === historyCourse.id ? historyCourse : null),
    };
    const app = scopedApp('owner', {
      overrides: {
        courses,
        courseWrites: serialCourseWriteFakeWithoutRollback({
          courses,
          modules: base.modules,
          lessons: base.lessons,
          replaceCourse: async (_tenantId, course) => {
            saved.push(course);
            return course;
          },
        }),
        entityVersions: {
          list: async () => [
            {
              id: storedVersion.id,
              entityKind: storedVersion.entityKind,
              entityId: storedVersion.entityId,
              ordinal: storedVersion.ordinal,
              schemaVersion: storedVersion.schemaVersion,
              createdAt: storedVersion.createdAt,
              createdBy: storedVersion.createdBy,
            },
          ],
          findById: async (_tenantId, id) => (id === storedVersion.id ? storedVersion : null),
        },
        auditEvents: {
          list: async () => ({ events: [], nextCursor: null }),
          record: async (_tenantId, event) => {
            recorded.push(event);
          },
        },
      },
    });
    return { app, saved, recorded };
  };

  it('lists versions with their ordinal', async () => {
    const response = await historyApp().app.request(
      `${API_PATHS.coursesHistory}?courseId=${historyCourse.id}`,
      { headers },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { versions: [{ id: 'version-1', ordinal: 2, subjectKind: 'course' }] },
    });
  });

  it('returns the snapshot preview and the fields that differ from the current state', async () => {
    const response = await historyApp().app.request(
      `${API_PATHS.coursesHistoryVersion}?id=${storedVersion.id}`,
      { headers },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        version: { ordinal: 2, currentSchemaVersion: 6 },
        preview: {
          fields: expect.arrayContaining([
            { name: 'title', value: { kind: 'text', value: 'Older name' } },
            { name: 'salesUrl', value: { kind: 'text', value: '' } },
          ]),
        },
        current: {
          fields: expect.arrayContaining([
            { name: 'title', value: { kind: 'text', value: 'Current name' } },
          ]),
        },
        changedFields: ['title'],
      },
    });
  });

  it('restores a version as a new save and records the audit event', async () => {
    const { app, saved, recorded } = historyApp();

    const response = await app.request(API_PATHS.coursesHistoryRestore, {
      method: 'POST',
      headers,
      body: JSON.stringify({ versionId: storedVersion.id }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { restored: { entityKind: 'course', entityId: 'course-1', restoredFromOrdinal: 2 } },
    });
    expect(saved).toMatchObject([{ id: 'course-1', name: 'Older name' }]);
    expect(recorded).toMatchObject([{ kind: 'content_version_restored' }]);
  });

  it('rejects a restore from a member session', async () => {
    const response = await scopedApp('member').request(API_PATHS.coursesHistoryRestore, {
      method: 'POST',
      headers,
      body: JSON.stringify({ versionId: storedVersion.id }),
    });

    expect(response.status).toBe(403);
  });
});


describe('staff member self-service routes', () => {
  it.each(['owner', 'admin'] as const)('initializes the %s own member and serves profile, erasure and progress', async (staffRole) => {
    const rows: Member[] = [];
    const base = deps({ members: rows });
    const user = { sessionId: 'staff-session', userId: 'staff-user', email: 'staff@example.org', name: 'Staff', emailVerified: true, image: null };
    const createMember = vi.fn(async (_tenantId: string, member: Member) => { rows.push(member); });
    const course: Course = {
      id: 'course-1', tenantId: acme.id, name: 'Course', description: '', imageUrl: null,
      moduleOrder: ['module-1'], publiclyVisible: false, legacyId: null, createdAt: base.clock.nowIso(),
    };
    const module: CourseModule = {
      id: 'module-1', tenantId: acme.id, courseIds: [course.id], title: 'Module', prefix: null, name: 'Module',
      chapters: [{ id: 'chapter-1', name: 'Chapter', contents: [{ id: 'content-1', name: 'Lesson', lessonId: 'lesson-1' }] }],
      legacyId: null, createdAt: base.clock.nowIso(),
    };
    const findById = async (tenantId: string, memberId: string) => rows.find((row) => row.tenantId === tenantId && row.id === memberId) ?? null;
    const updateProfile = async (tenantId: string, memberId: string, patch: Partial<Member>) => {
      const row = await findById(tenantId, memberId);
      if (row === null) return null;
      Object.assign(row, patch);
      return row;
    };
    const saveLastViewed = vi.fn(base.progress.setLastViewed);
    const app = buildApp({
      ...base,
      marketing: marketingDeps(),
      authPort: { ...base.authPort, getAuthenticatedUser: async () => user, ensureUser: async () => ({ userId: user.userId, created: false }) },
      tenantAccess: {
        ...base.tenantAccess,
        findStaffGrant: async () => ({ tenant: acme, staffRole, source: 'direct' }),
        findMember: async (tenantId, userId) => rows.find((row) => row.tenantId === tenantId && row.userId === userId) ?? null,
      },
      members: {
        ...base.members, create: createMember, findById,
        updateDisplayName: (tenantId, memberId, displayName) => updateProfile(tenantId, memberId, { displayName }),
        updateLanguage: (tenantId, memberId, language) => updateProfile(tenantId, memberId, { language }),
        updateVideoAutoplay: (tenantId, memberId, videoAutoplay) => updateProfile(tenantId, memberId, { videoAutoplay }),
      },
      courses: { ...base.courses, list: async () => [course], findById: async () => course },
      modules: { ...base.modules, list: async () => [module] },
      progress: { ...base.progress, setLastViewed: saveLastViewed },
    });
    const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };
    const profile = await app.request(API_PATHS.meProfile, {
      method: 'POST', headers, body: JSON.stringify({ displayName: 'My name', language: 'en', videoAutoplay: false }),
    });
    expect(profile.status).toBe(200);
    expect(await profile.json()).toMatchObject({ data: { displayName: 'My name', language: 'en', videoAutoplay: false } });
    expect(rows).toHaveLength(1);
    const ownMember = rows[0];
    expect(ownMember).toMatchObject({ userId: user.userId, tenantId: acme.id, email: user.email });
    const me = await app.request(API_PATHS.me, { headers });
    expect(await me.json()).toMatchObject({ data: { tenant: { staffRole, memberId: ownMember?.id }, impersonation: null } });
    for (const path of [API_PATHS.memberErasureRequest, API_PATHS.memberDataExport, `${API_PATHS.studentProgress}?courseId=course-1`]) {
      const response = await app.request(path, { headers });
      expect(response.status, path).toBe(200);
    }
    const erasure = await app.request(API_PATHS.memberErasureRequest, { method: 'POST', headers, body: JSON.stringify({ confirmEmail: user.email }) });
    expect(erasure.status).toBe(200);
    expect(await erasure.json()).toMatchObject({ data: { request: { memberId: ownMember?.id, tenantId: acme.id } } });
    for (const [path, body] of [
      [API_PATHS.studentLastViewed, { courseId: course.id, lessonId: 'lesson-1' }],
      [API_PATHS.studentLessonComplete, { lessonId: 'lesson-1' }],
      [API_PATHS.studentLessonUncomplete, { lessonId: 'lesson-1' }],
      [API_PATHS.studentLessonComplete, { lessonId: 'lesson-1', courseId: course.id }],
      [API_PATHS.studentLessonUncomplete, { lessonId: 'lesson-1', courseId: course.id }],
    ] as const) {
      const response = await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
      expect(response.status, path).toBe(200);
      expect(await response.json()).toMatchObject({ data: { progress: { courseId: course.id } } });
    }
    expect(saveLastViewed).toHaveBeenCalledWith(acme.id, expect.objectContaining({ memberId: ownMember?.id, lessonId: 'lesson-1' }));
    expect(createMember).toHaveBeenCalledOnce();
  });
});


describe('unlisted and free checkout', () => {
  const hidden: Product = {
    ...product({ id: 'hidden', tenantId: 't-acme', title: 'Private offer', published: true }),
    visibility: 'unlisted', priceCents: 0,
  };
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };

  it('omits unlisted products from listings but serves direct checkout by id and slug with distinct ETags', async () => {
    const app = buildApp(deps({ products: [hidden] }));
    const listed = await app.request(API_PATHS.publicOffer, { headers });
    expect(await listed.json()).toMatchObject({ ok: true, data: { products: [] } });
    const direct = await app.request(`${API_PATHS.publicOffer}?productRef=hidden`, {
      headers: { ...headers, 'if-none-match': listed.headers.get('etag') ?? '' },
    });
    expect(direct.status).toBe(200);
    expect(await direct.json()).toMatchObject({ ok: true, data: { products: [{ id: 'hidden' }] } });
    expect(direct.headers.get('etag')).not.toBe(listed.headers.get('etag'));
    const invalid = await app.request(`${API_PATHS.publicOffer}?productRef=`, { headers });
    expect(invalid.status).toBe(400);
  });

  it('fulfills a guest zero-price purchase with an order, grant and consent without Stripe or dev payments', async () => {
    const base = deps({ products: [hidden] });
    installCheckoutOrderStore(base);
    const createSession = vi.fn(base.payment.createCheckoutSession);
    base.payment.createCheckoutSession = createSession;
    const createOrder = vi.fn(base.orders.create);
    base.orders.create = createOrder;
    const recordConsent = vi.fn(base.consents.record);
    base.consents.record = recordConsent;
    base.tenants.findSettings = async () => ({
      name: 'Acme', logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null,
      faviconUrl: null, socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null,
      bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
      ogTitle: null, ogDescription: null, ogImageUrl: null,
      supportEmail: null, supportUrl: null, termsUrl: 'https://acme.example/terms',
      privacyUrl: 'https://acme.example/privacy', defaultHomeSpaceId: null,
    });
    const createGrant = vi.fn(async () => true);
    const enrollment = base.enrollmentTransaction.run;
    base.enrollmentTransaction.run = (operation) => enrollment((transaction) => operation({
      ...transaction, grants: { ...transaction.grants, createGrant },
    }));
    const app = buildApp(base);
    const start = (termsAccepted: boolean) => app.request(API_PATHS.checkoutSession, {
      method: 'POST', headers,
      body: JSON.stringify({ productId: hidden.id, email: 'guest@example.com', termsAccepted }),
    });
    expect((await start(false)).status).toBe(400);
    expect(createGrant).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
    const response = await start(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: {
      free: true, url: expect.stringContaining('http://acme.localhost:48730/checkout/hidden?status=success&purchase_kind=one_time&session_id=free_'),
    } });
    expect(createSession).not.toHaveBeenCalled();
    expect(createGrant).toHaveBeenCalledOnce();
    expect(createOrder).toHaveBeenCalledWith('t-acme', expect.objectContaining({ productId: hidden.id, amountCents: 0, status: 'paid' }));
    expect(recordConsent).toHaveBeenCalledWith('t-acme', expect.objectContaining({ email: 'guest@example.com' }));
  });

  const trackedFreeCheckout = () => {
    const base = deps({ products: [hidden] });
    installCheckoutOrderStore(base);
    const stock = createStockRepositoryFake();
    stock.track('t-acme', hidden.id, 1);
    base.stock = stock.repository;
    const fulfilments = createFreeCheckoutFulfilmentFake();
    base.freeCheckoutFulfilments = fulfilments.repository;
    base.tenants.findSettings = async () => ({
      name: 'Acme', logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null,
      faviconUrl: null, socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null,
      bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
      ogTitle: null, ogDescription: null, ogImageUrl: null,
      supportEmail: null, supportUrl: null, termsUrl: 'https://acme.example/terms',
      privacyUrl: 'https://acme.example/privacy', defaultHomeSpaceId: null,
    });
    const start = (app: ReturnType<typeof buildApp>, email: string) => app.request(API_PATHS.checkoutSession, {
      method: 'POST', headers,
      body: JSON.stringify({ productId: hidden.id, email, termsAccepted: true }),
    });
    return { base, stock, fulfilments, start };
  };

  it('commits the last tracked piece of a free checkout and refuses the next buyer with sold_out', async () => {
    const { base, stock, start } = trackedFreeCheckout();
    const app = buildApp(base);
    expect((await start(app, 'first@example.com')).status).toBe(200);
    expect(stock.levels.get('t-acme', hidden.id)).toMatchObject({ onHand: 0, reserved: 0 });
    expect(stock.events.map((event) => event.type)).toContain('committed_late');
    const second = await start(app, 'second@example.com');
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, error: { code: 'sold_out' } });
  });

  it('returns the free fulfilment failure and logs the release failure when releasing the hold throws', async () => {
    const { base, stock, start } = trackedFreeCheckout();
    base.checkoutSnapshots = { markProviderPending: async () => undefined, create: async () => undefined, attachProviderSession: async () => undefined, findById: async () => null, findByProviderSession: async () => null };
    const release = vi.spyOn(stock.repository, 'release').mockRejectedValueOnce(new Error('Stock storage unavailable'));
    const logger = { error: vi.fn(), warn: vi.fn() };
    base.logger = logger;
    const response = await start(buildApp(base), 'first@example.com');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Checkout snapshot not found' } });
    expect(release).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith('[checkout] cleanup after a failed checkout failed: Stock storage unavailable');
  });

  it('keeps the free checkout hold and a pending fulfilment for redelivery when fulfilment throws', async () => {
    const { base, stock, fulfilments, start } = trackedFreeCheckout();
    base.checkoutSnapshots = { markProviderPending: async () => undefined, create: async () => undefined, attachProviderSession: async () => undefined, findById: async () => null, findByProviderSession: async () => null };
    base.processedPaymentEvents.claim = async () => { throw new Error('Payment event storage unavailable'); };
    const logger = { error: vi.fn(), warn: vi.fn() };
    base.logger = logger;
    const response = await start(buildApp(base), 'first@example.com');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { free: true } });
    expect(stock.levels.get('t-acme', hidden.id)).toMatchObject({ onHand: 1, reserved: 1 });
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    expect(fulfilments.intents).toMatchObject([{ tenantId: 't-acme', status: 'pending', attempts: 1, lastError: 'thrown' }]);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Payment event storage unavailable'));
  });

  it('answers a transient free fulfilment failure with success, keeps the hold and logs the cause', async () => {
    const { base, stock, fulfilments, start } = trackedFreeCheckout();
    const snapshots = new Map<string, CheckoutSnapshot>();
    base.checkoutSnapshots = {
      markProviderPending: async () => undefined,
      create: async (_, snapshot) => { snapshots.set(snapshot.id, snapshot); },
      attachProviderSession: async () => undefined,
      findById: async (_, id) => snapshots.get(id) ?? null,
      findByProviderSession: async () => null,
    };
    base.paymentTransaction.run = async () => { throw new Error('Order storage unavailable on db-node-7'); };
    const logger = { error: vi.fn(), warn: vi.fn() };
    base.logger = logger;
    const response = await start(buildApp(base), 'first@example.com');
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('Order storage unavailable');
    expect(JSON.parse(text)).toMatchObject({ ok: true, data: { free: true } });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[stripe-webhook] tenant=t-acme'));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Order storage unavailable on db-node-7'));
    expect(stock.levels.get('t-acme', hidden.id)).toMatchObject({ onHand: 1, reserved: 1 });
    expect(stock.events.map((event) => event.type)).toEqual(['reserved']);
    expect(fulfilments.intents).toMatchObject([{ status: 'pending', lastError: 'internal' }]);
  });
});

describe('post purge route', () => {
  it.each(['member', 'staff', 'owner'] as const)('authorizes %s and returns a purge receipt', async (scope) => {
    const purge = vi.fn<AppDeps['posts']['purge']>(async () => true);
    const app = scopedApp(scope, { overrides: { posts: { ...deps().posts, purge } } });
    const response = await app.request(API_PATHS.postsPurge.replace(':postId', 'post-1'), {
      method: 'DELETE', headers: { [TENANT_HEADER]: acme.slug },
    });
    expect(response.status).toBe(scope === 'member' ? 403 : 200);
    if (scope === 'member') {
      expect(purge).not.toHaveBeenCalled();
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    } else {
      expect(await response.json()).toEqual({ ok: true, data: { id: 'post-1' } });
      expect(purge).toHaveBeenCalledWith(acme.id, 'post-1', expect.objectContaining({ kind: 'post_purged', actorUserId: 'user-1', reason: 'post-1' }));
    }
  });

  it('rejects a missing or live post', async () => {
    const response = await scopedApp('staff').request(API_PATHS.postsPurge.replace(':postId', 'missing'), {
      method: 'DELETE', headers: { [TENANT_HEADER]: acme.slug },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('API-key activity reports', () => {
  const query = '?from=1998-08-01T00:00:00Z&to=1998-09-01T00:00:00Z&pivot=1998-08-15T00:00:00Z';
  const setup = (options: { scopes?: TenantApiKey['scopes']; expired?: boolean; revoked?: boolean; limited?: boolean } = {}) => {
    const configured = deps();
    const summary = vi.fn(configured.activityReports.activitySummary);
    const member = vi.fn(configured.activityReports.memberActivity);
    configured.activityReports = { activitySummary: summary, memberActivity: member };
    configured.tenantApiKeys.findActiveByHash = async (tenantId, hash) => tenantId === 't-acme' && hash === 'hash:report-key' && !options.revoked ? {
      id: 'report-key', tenantId, name: 'Reporting', keyHash: hash, scopes: options.scopes === undefined ? ['report:read'] : options.scopes,
      createdAt: '1998-07-01T00:00:00.000Z', expiresAt: options.expired ? '1998-07-02T00:00:00.000Z' : null, revokedAt: null,
    } : null;
    const claim = vi.fn(async () => !options.limited);
    configured.apiKeyRateLimits.claim = claim;
    return { app: buildApp(configured), summary, member, claim };
  };
  it('cannot enroll members with a read-only report key', async () => {
    const response = await setup().app.request(API_PATHS.m2mEnroll, {
      method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'member@example.test', productId: 'product' }),
    });
    expect(response.status).toBe(403);
  });
  for (const path of [API_PATHS.activitySummary, API_PATHS.memberActivity]) {
    it(`${path} accepts only report-scoped keys and passes the authenticated tenant`, async () => {
      const { app, summary, member, claim } = setup();
      const response = await app.request(path + query, { headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key' } });
      expect(response.status).toBe(200);
      expect(path === API_PATHS.activitySummary ? summary : member).toHaveBeenCalledWith('t-acme', expect.objectContaining({ from: '1998-08-01T00:00:00.000Z' }));
      expect(claim).toHaveBeenCalledWith('t-acme', expect.objectContaining({ apiKeyId: 'report-key', period: 'minute', limit: 60 }));
    });
    it.each([null, ['enrollment'], ['marketing'], ['transactional'], ['import:content'], ['import:users'], ['subscriptions:read'], ['subscriptions:adopt']] as const)(`${path} refuses a key without report scope: %j`, async (scopes) => {
      const { app, summary, member } = setup({ scopes: scopes === null ? null : [...scopes] });
      expect((await app.request(path + query, { headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key' } })).status).toBe(403);
      expect(summary).not.toHaveBeenCalled();
      expect(member).not.toHaveBeenCalled();
    });
    it(`${path} rejects absent, expired, revoked and foreign-tenant keys`, async () => {
      for (const options of [{ expired: true }, { revoked: true }]) {
        expect((await setup(options).app.request(path + query, { headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key' } })).status).toBe(401);
      }
      expect((await setup().app.request(path + query, { headers: { [TENANT_HEADER]: 'acme', authorization: 'Bearer session-token' } })).status).toBe(401);
      expect((await setup().app.request(path + query, { headers: { [TENANT_HEADER]: 'globex', 'x-api-key': 'report-key' } })).status).toBe(401);
    });
    it(`${path} enforces the existing key rate policy before querying`, async () => {
      const { app, summary, member } = setup({ limited: true });
      const response = await app.request(path + query, { headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key' } });
      expect(response.status).toBe(429);
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(summary).not.toHaveBeenCalled();
      expect(member).not.toHaveBeenCalled();
    });
    it(`${path} rejects invalid ranges`, async () => {
      expect((await setup().app.request(path + '?from=invalid&to=invalid', { headers: { [TENANT_HEADER]: 'acme', 'x-api-key': 'report-key' } })).status).toBe(400);
    });
  }
});

describe('staff Stripe test mode routes', () => {
  const headers = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json', cookie: 'session=staff' };
  const crypto: AppDeps['secretCrypto'] = {
    encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
    decrypt: (value) => ok(value.ciphertext),
  };

  it.each(['member', 'none', 'staff', 'owner'] as const)('returns the parcel locker map token to buyers only, never to tenant staff: %s', async (scope) => {
    const base = deps();
    const app = scopedApp(scope, { overrides: { tenants: { ...base.tenants, findSettings: async (tenantId) => {
      const settings = await base.tenants.findSettings(tenantId);
      return settings === null ? null : { ...settings, inpostGeowidgetToken: 'public-map-token' };
    } } } });
    const staff = scope === 'staff' || scope === 'owner';
    const config = await app.request(API_PATHS.publicPaymentConfig, { headers });
    expect(await config.json()).toMatchObject({ ok: true, data: {
      canTest: staff, inpostGeowidgetToken: staff ? null : 'public-map-token', inpostGeowidgetWithheld: staff,
    } });
  });

  it('reports no withheld map for staff when the workspace has no parcel locker map token', async () => {
    const config = await scopedApp('owner').request(API_PATHS.publicPaymentConfig, { headers });
    expect(await config.json()).toMatchObject({ ok: true, data: { canTest: true, inpostGeowidgetToken: null, inpostGeowidgetWithheld: false } });
  });

  it.each(['member', 'none', 'staff', 'owner'] as const)('exposes the switch only to tenant staff: %s', async (scope) => {
    const app = scopedApp(scope);
    const config = await app.request(API_PATHS.publicPaymentConfig, { headers });
    expect(await config.json()).toMatchObject({ data: { canTest: scope === 'staff' || scope === 'owner', testEnabled: false } });
    const enable = await app.request(API_PATHS.stripeTestSession, { method: 'POST', headers, body: JSON.stringify({ enabled: true }) });
    expect(enable.status).toBe(scope === 'staff' || scope === 'owner' ? 200 : 403);
  });

  it('sets an expiring HttpOnly flag, rechecks membership and rejects cross-origin switches', async () => {
    const app = scopedApp('staff', { overrides: { secretCrypto: crypto } });
    const enable = await app.request(API_PATHS.stripeTestSession, { method: 'POST', headers, body: JSON.stringify({ enabled: true }) });
    const cookie = enable.headers.get('set-cookie')?.split(';')[0];
    if (cookie === undefined) throw new Error('Missing test session cookie');
    expect(enable.headers.get('set-cookie')).toContain('HttpOnly');
    expect(enable.headers.get('set-cookie')).toContain('SameSite=Strict');
    const config = await app.request(API_PATHS.publicPaymentConfig, { headers: { ...headers, cookie } });
    expect(await config.json()).toMatchObject({ data: { testEnabled: true } });
    const demoted = await scopedApp('member', { overrides: { secretCrypto: crypto } }).request(API_PATHS.publicPaymentConfig, { headers: { ...headers, cookie } });
    expect(await demoted.json()).toMatchObject({ data: { canTest: false, testEnabled: false } });
    const crossOrigin = await app.request(API_PATHS.stripeTestSession, { method: 'POST', headers: { ...headers, origin: 'https://another.example.test' }, body: JSON.stringify({ enabled: true }) });
    expect(crossOrigin.status).toBe(403);
  });

  it('ignores a requested test mode in an ordinary checkout body', async () => {
    const base = deps();
    const create = vi.fn(base.payment.createCheckoutSession);
    const app = scopedApp('member', { overrides: {
      payment: { ...base.payment, createCheckoutSession: create },
      tenantSecrets: { ...base.tenantSecrets, findByKey: async (_tenantId, key) => ({
        id: key, tenantId: acme.id, key, ciphertext: 'cipher', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: '2026-09-12T12:00:00.000Z',
      }) },
    } });
    const response = await app.request(API_PATHS.checkoutSession, { method: 'POST', headers,
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@example.test', mode: 'test', termsAccepted: true }) });
    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));
  });

  it('retires the inline payment session of a checkout attempt and reveals nothing else', async () => {
    const base = deps();
    const attempts = createCheckoutInlineAttemptFake();
    const attemptId = '7d1c2a40-5d43-4bd6-9a1e-3f0f4b8d2c11';
    const now = '2026-12-22T12:00:00.000Z';
    const claimed = await attempts.repository.claim(acme.id, attemptId, now);
    const keyVersion = 'stripe.restrictedKey:2026-09-12T12:00:00.000Z';
    await attempts.repository.settle(acme.id, attemptId, claimed.generation, { claimedAt: now, mode: 'live', keyVersion, sessionId: null }, now);
    await attempts.repository.record(acme.id, attemptId, claimed.generation, 'cs_inline_open', now);
    const expire = vi.fn(async () => ok({ expired: true as const }));
    const sweep = vi.fn(async () => ok({ expired: 0 }));
    const overrides: Partial<AppDeps> = {
      stripeElementsEnabled: true,
      clock: { nowIso: () => now },
      secretCrypto: crypto,
      checkoutInlineAttempts: attempts.repository,
      payment: { ...base.payment, expireCheckoutSession: expire, expireOpenInlineSessions: sweep },
      tenantSecrets: { ...base.tenantSecrets, findByKey: async (_tenantId, key) => ({
        id: key, tenantId: acme.id, key, ciphertext: 'rk_live_example', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: '2026-09-12T12:00:00.000Z',
      }) },
    };
    const disabled = scopedApp('none', { overrides: { ...overrides, stripeElementsEnabled: false } });
    const refused = await disabled.request(API_PATHS.checkoutInlineRetire, { method: 'POST', headers, body: JSON.stringify({ attemptId, generation: 1 }) });
    expect(refused.status).toBe(400);
    expect(expire).not.toHaveBeenCalled();
    const app = scopedApp('none', { overrides });
    const retire = (body: unknown) => app.request(API_PATHS.checkoutInlineRetire, { method: 'POST', headers, body: JSON.stringify(body) });

    expect((await retire({ attemptId: 'not-a-uuid', generation: 1 })).status).toBe(400);
    expect((await retire({ attemptId })).status).toBe(400);
    const retired = await retire({ attemptId, generation: 1 });
    expect(retired.headers.get('cache-control')).toBe('no-store');
    expect(await retired.json()).toEqual({ ok: true, data: { retired: true } });
    expect(expire).toHaveBeenCalledWith({ mode: 'live', tenantId: acme.id, sessionId: 'cs_inline_open' }, { restrictedKey: 'rk_live_example' });
    expect(sweep).toHaveBeenCalledExactlyOnceWith({
      mode: 'live', tenantId: acme.id, inlineAttemptId: attemptId, createdSince: '2026-12-22T11:45:00.000Z', beforeGeneration: 2,
    }, { restrictedKey: 'rk_live_example' });
    expect(await (await retire({ attemptId, generation: 2 })).json()).toEqual({ ok: true, data: { retired: false } });
    expect(await (await retire({ attemptId: '0b8e7f52-4a3c-4d1e-9f6a-2c5d7e8f9a10', generation: 1 })).json()).toEqual({ ok: true, data: { retired: false } });
  });

  const testSlotDeps = (base: AppDeps, overrides: Partial<AppDeps>): Partial<AppDeps> => ({
    secretCrypto: crypto,
    tenantSecrets: { ...base.tenantSecrets, findByKey: async (_tenantId, key) => ({
      id: key, tenantId: acme.id, key, ciphertext: 'rk_test_slot', iv: 'iv', authTag: 'tag',
      maskedPreview: 'masked', updatedAt: '2026-09-12T12:00:00.000Z',
    }) },
    ...overrides,
  });

  const enableTestSession = async (app: ReturnType<typeof buildApp>): Promise<string> => {
    const enabled = await app.request(API_PATHS.stripeTestSession, { method: 'POST', headers, body: JSON.stringify({ enabled: true }) });
    const cookie = enabled.headers.get('set-cookie')?.split(';')[0];
    if (cookie === undefined) throw new Error('Missing test session cookie');
    return cookie;
  };

  it('never sends the live publishable key when a test slot has only a restricted key', async () => {
    const base = deps();
    const overrides = {
      ...testSlotDeps(base, { tenantSecrets: { ...base.tenantSecrets, findByKey: async (tenantId, key) => {
        if (key === 'stripe.testPublishableKey') return null;
        const ciphertext = key === 'stripe.publishableKey' ? 'tag:pk_live_example' : key === 'stripe.testRestrictedKey' ? 'rk_test_example' : 'rk_live_example';
        return { id: key, tenantId, key, ciphertext, iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: '2026-09-12T12:00:00.000Z' };
      } } }),
      stripeElementsEnabled: true,
    };
    const app = scopedApp('staff', { overrides });
    const live = await app.request(API_PATHS.publicPaymentConfig, { headers });
    expect(await live.json()).toMatchObject({ data: { stripePublishableKey: 'pk_live_example' } });
    const cookie = await enableTestSession(app);
    const sandbox = await app.request(API_PATHS.publicPaymentConfig, { headers: { ...headers, cookie } });
    expect(await sandbox.json()).toMatchObject({ data: { testEnabled: true, testConfigured: true, stripePublishableKey: null } });
  });

  it('records no member, consent capture or Stripe session when a test checkout is rejected', async () => {
    const base = deps();
    const createMember = vi.fn(base.members.create);
    const createCapture = vi.fn(base.checkoutConsentCaptures.create);
    const createSession = vi.fn(base.payment.createCheckoutSession);
    let storedMember: Member | null = null;
    const app = scopedApp('staff', { overrides: testSlotDeps(base, {
      members: {
        ...base.members,
        findById: async () => storedMember,
        findByEmail: async () => storedMember,
        create: async (tenantId, member) => {
          storedMember = member;
          await createMember(tenantId, member);
        },
      },
      checkoutConsentCaptures: { ...base.checkoutConsentCaptures, create: createCapture },
      payment: { ...base.payment, createCheckoutSession: createSession },
    }) });
    const cookie = await enableTestSession(app);
    const membersBefore = createMember.mock.calls.length;

    const response = await app.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...headers, cookie },
      body: JSON.stringify({ productId: 'acme-published', termsAccepted: true, couponCode: 'SUMMER' }) });

    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(createMember.mock.calls).toHaveLength(membersBefore);
    expect(createCapture).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it('refuses a staff test checkout of a product sold only through sales links exactly like an unknown product', async () => {
    const answer = async (stored: 'sales_links_only' | 'missing') => {
      const base = deps();
      const createSession = vi.fn(base.payment.createCheckoutSession);
      const createOrder = vi.fn(base.orders.create);
      const app = scopedApp('staff', { overrides: testSlotDeps(base, {
        products: { ...base.products, findById: async (tenantId, id) => {
          const found = await base.products.findById(tenantId, id);
          if (id !== 'acme-published' || found === null) return found;
          return stored === 'missing' ? null : { ...found, salesChannel: 'sales_links_only' };
        } },
        payment: { ...base.payment, createCheckoutSession: createSession },
        orders: { ...base.orders, create: createOrder },
      }) });
      const cookie = await enableTestSession(app);
      const response = await app.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...headers, cookie },
        body: JSON.stringify({ productId: 'acme-published', termsAccepted: true }) });
      expect(createSession).not.toHaveBeenCalled();
      expect(createOrder).not.toHaveBeenCalled();
      return { status: response.status, body: await response.text() };
    };
    const refused = await answer('sales_links_only');
    expect(refused.status).toBe(404);
    expect(refused).toEqual(await answer('missing'));
  });

  it('keeps a started test checkout out of the consent capture table', async () => {
    const base = deps();
    const createCapture = vi.fn(base.checkoutConsentCaptures.create);
    const createOrder = vi.fn(base.orders.create);
    const app = scopedApp('staff', { overrides: testSlotDeps(base, {
      checkoutConsentCaptures: { ...base.checkoutConsentCaptures, create: createCapture },
      orders: { ...base.orders, create: createOrder },
    }) });
    const cookie = await enableTestSession(app);

    const response = await app.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...headers, cookie },
      body: JSON.stringify({ productId: 'acme-published', termsAccepted: true }) });

    expect(response.status).toBe(200);
    expect(createCapture).not.toHaveBeenCalled();
    expect(createOrder).toHaveBeenCalledWith(acme.id, expect.objectContaining({ mode: 'test' }));
  });

  it('selects the test endpoint secret and ignores a signed livemode mismatch', async () => {
    const base = deps();
    const resolve = vi.fn(base.secretResolver.resolve);
    const verify = vi.fn<AppDeps['payment']['verifyWebhookEvent']>(async () => ok({
      id: 'evt-mismatch', type: 'checkout.session.completed', objectId: 'cs-mismatch', checkoutSession: null, livemode: true,
    }));
    const createOrder = vi.fn(base.orders.create);
    const app = buildApp({ ...base, secretResolver: { resolve }, orders: { ...base.orders, create: createOrder },
      payment: { ...base.payment, verifyWebhookEvent: verify } });
    const response = await app.request('/api/webhooks/stripe/t-acme?mode=test', { method: 'POST', body: '{}' });
    expect(await response.json()).toMatchObject({ data: { received: true, processed: false } });
    expect(resolve).toHaveBeenCalledWith('t-acme', 'stripe.testWebhookSecret');
    expect(verify).toHaveBeenCalledWith({
      tenantId: 't-acme',
      mode: 'test',
      payloadRaw: '{}',
      signatureHeader: '',
      webhookSecret: 'plaintext',
      admitProviderLookup: expect.any(Function),
    });
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('Stripe subscription adoption authorization', () => {
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json', 'x-api-key': 'adoption-key' };
  const payload = { subscriptionId: 'sub_existing', memberId: 'member-1', productId: 'product-1' };

  it.each([null, 'enrollment', 'marketing', 'transactional', 'import:content', 'import:users', 'subscriptions:read', 'subscriptions:adopt'] as const)(
    'requires an explicit subscription scope: %s', async (scope) => {
      const base = deps();
      base.tenantApiKeys.findActiveByHash = async (tenantId, hash) => tenantId === acme.id && hash === 'hash:adoption-key' ? {
        id: 'key-1', tenantId, name: 'Migration', keyHash: hash, scopes: scope === null ? null : [scope],
        createdAt: '1998-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null,
      } : null;
      base.members.findById = async () => memberSchema.parse({
        id: payload.memberId, tenantId: acme.id, userId: 'user-1', email: 'buyer@example.com',
        displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {},
        createdAt: '1998-07-01T00:00:00.000Z', deletedAt: null,
      });
      const retrieve = vi.fn(async () => ok({
        id: payload.subscriptionId, status: 'active', currentPeriodEnd: '1998-08-01T00:00:00.000Z',
        cancelAtPeriodEnd: false, customerId: 'cus_existing', customerEmail: 'buyer@example.com', metadataTenantId: null,
        price: { id: 'price_existing', amountCents: 3500, currency: 'EUR' as const, interval: 'month' as const, intervalCount: 1 },
      }));
      const list = vi.fn(async () => ok({ subscriptions: [
        { id: 'sub_existing', status: 'active', providerPriceId: 'price_existing', customerId: 'cus_existing', metadataTenantId: null },
        { id: 'sub_unadopted', status: 'active', providerPriceId: 'price_other', customerId: 'cus_other', metadataTenantId: acme.id },
      ], nextCursor: null }));
      base.payment.retrieveStripeSubscription = retrieve;
      base.payment.listStripeSubscriptions = list;
      base.subscriptions.listKnownProviderSubscriptionIds = async () => ['sub_existing'];
      const createGrant = vi.spyOn(base.grants, 'createGrant');
      const app = buildApp(base);
      const listing = await app.request(API_PATHS.m2mListStripeSubscriptions, { headers });
      expect(listing.status).toBe(scope === 'subscriptions:read' ? 200 : 403);
      expect(list).toHaveBeenCalledTimes(scope === 'subscriptions:read' ? 1 : 0);
      if (scope === 'subscriptions:read') {
        expect(list).toHaveBeenCalledWith(acme.id, {});
        expect(await listing.json()).toMatchObject({ ok: true, data: { subscriptions: [
          { id: 'sub_existing', adopted: true }, { id: 'sub_unadopted', adopted: false },
        ] } });
      }
      const response = await app.request(API_PATHS.m2mAdoptStripeSubscription, {
        method: 'POST', headers, body: JSON.stringify({ ...payload, productId: 'acme-published' }),
      });
      expect(response.status).toBe(scope === 'subscriptions:adopt' ? 200 : 403);
      expect(retrieve).toHaveBeenCalledTimes(scope === 'subscriptions:adopt' ? 1 : 0);
      expect(createGrant).toHaveBeenCalledTimes(scope === 'subscriptions:adopt' ? 1 : 0);
      if (scope === 'subscriptions:adopt') {
        expect(retrieve).toHaveBeenCalledWith(acme.id, payload.subscriptionId);
        expect(await response.json()).toMatchObject({ ok: true, data: { subscriptionCreated: true, grantCreated: true } });
      }
    },
  );

  it('rejects absent and cross-tenant API keys and enforces the rate limit', async () => {
    const base = deps();
    const retrieve = vi.fn(async () => err(validation('Reached Stripe')));
    base.payment.retrieveStripeSubscription = retrieve;
    const request = { method: 'POST', headers, body: JSON.stringify(payload) };
    expect((await buildApp(base).request(API_PATHS.m2mAdoptStripeSubscription, request)).status).toBe(401);
    base.tenantApiKeys.findActiveByHash = async (tenantId) => tenantId === acme.id ? {
      id: 'key-1', tenantId, name: 'Migration', keyHash: 'hash:adoption-key', scopes: ['subscriptions:adopt'],
      createdAt: '1998-01-01T00:00:00.000Z', expiresAt: null, revokedAt: null,
    } : null;
    base.apiKeyRateLimits.claim = async () => false;
    expect((await buildApp(base).request(API_PATHS.m2mAdoptStripeSubscription, request)).status).toBe(429);
    expect((await buildApp(base).request(API_PATHS.m2mAdoptStripeSubscription, { ...request, headers: { ...headers, host: 'globex.localhost:48730' } })).status).toBe(401);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('denies ordinary members on Studio adoption and Stripe listing', async () => {
    const app = scopedApp('member');
    expect((await app.request(API_PATHS.adoptStripeSubscription, { method: 'POST', headers, body: JSON.stringify(payload) })).status).toBe(403);
    expect((await app.request(API_PATHS.listStripeSubscriptions, { headers })).status).toBe(403);
  });
});


describe('operator provisioning public-surface regression', () => {
  it('mounts operator routes only on the internal surface and excludes public manifests', async () => {
    const base = deps();
    const publicApp = new Hono<AppVars>();
    registerPublicRoutes(publicApp, base);
    for (const [route, mechanism] of [
      [API_ROUTES.operatorTenantProvision, 'Operator secret'],
      [API_ROUTES.operatorTenantReadiness, 'Operator secret'],
      [API_ROUTES.operatorErasureBackfill, 'Operator secret'],
      [API_ROUTES.secretFingerprints, 'Secret fingerprint read secret'],
    ] as const) {
      expect(publicRouteManifestEntry(route)).toBeUndefined();
      expect(publicApp.routes.some((candidate) => candidate.path === route.path)).toBe(false);
      expect(selfAuthenticatingRouteManifestEntry(route)?.mechanism).toBe(mechanism);
      expect(collectRuntimeRoutes().some((candidate) => candidate.path === route.path && candidate.method === route.method)).toBe(true);
    }
    const app = buildApp(base);
    expect((await app.request(API_PATHS.operatorTenantProvision, { method: 'POST', body: '{}' })).status).toBe(401);
    expect(selfAuthenticatingRouteManifestEntry(API_ROUTES.operatorErasureBackfill)).toMatchObject({ capability: 'erasure:backfill' });
    expect(await app.request(API_PATHS.operatorErasureBackfill, { method: 'POST', body: '{}',
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    })).toHaveProperty('status', 200);
    expect((await app.request(API_PATHS.operatorTenantReadiness.replace(':slug', 'acme'))).status).toBe(401);
    expect((await app.request(API_PATHS.secretFingerprints)).status).toBe(401);
  });

  it('hides every internal route from a request that came through the proxy when internal routes are unproxied-only', async () => {
    const warn = vi.fn<(message: string) => void>();
    const app = buildApp({ ...deps({ logger: { error: () => undefined, warn } }), internalRoutesProxyHeader: 'x-forwarded-for' });
    const internalRoutes = app.routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api/internal/'));
    expect(internalRoutes.length).toBeGreaterThan(10);
    for (const route of internalRoutes) {
      const response = await app.request(route.path.replace(/:[^/]+/gu, 'x').replace(/\*/gu, 'x'), {
        method: route.method, headers: { 'x-forwarded-for': '203.0.113.7' },
      });
      expect(response.status, `${route.method} ${route.path}`).toBe(404);
    }
    expect(warn).toHaveBeenCalledWith('Refused POST "/api/internal/reseed-acme": internal routes are not served through the proxy');
    expect(warn.mock.calls.flat().join('\n')).not.toContain('203.0.113.7');
    const operator = { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' };
    expect(await app.request(API_PATHS.operatorErasureBackfill, { method: 'POST', body: '{}', headers: operator }))
      .toHaveProperty('status', 200);
    expect(await app.request(API_PATHS.health, { headers: { 'x-forwarded-for': '203.0.113.7' } }))
      .toHaveProperty('status', 200);
  });

  it('answers the edge publication check on the fingerprint route with 404 before any secret check, and a port-forward with 401', async () => {
    const app = buildApp({ ...deps(), internalRoutesProxyHeader: 'x-forwarded-for' });
    const asTheEdgeForwardsAClientThatSentNoHeader = { 'x-forwarded-for': '198.51.100.20' };
    expect(await app.request(API_PATHS.secretFingerprints, { headers: asTheEdgeForwardsAClientThatSentNoHeader })).toHaveProperty('status', 404);
    expect(await app.request(API_PATHS.secretFingerprints, {
      headers: { ...asTheEdgeForwardsAClientThatSentNoHeader, [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'test-secret-fingerprint-read-secret' },
    })).toHaveProperty('status', 404);
    expect(await app.request(API_PATHS.secretFingerprints)).toHaveProperty('status', 401);
    expect(await app.request(API_PATHS.secretFingerprints, {
      headers: { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'test-secret-fingerprint-read-secret' },
    })).toHaveProperty('status', 200);
  });

  it('answers a wrong read secret on the fingerprint route exactly like a wrong secret on the other operator routes', async () => {
    const app = buildApp(deps());
    const readiness = await app.request(API_PATHS.operatorTenantReadiness.replace(':slug', 'acme'), {
      headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'wrong-operator-secret' },
    });
    const fingerprints = await app.request(API_PATHS.secretFingerprints, {
      headers: { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'wrong-read-secret' },
    });
    expect(fingerprints.status).toBe(readiness.status);
    expect(await fingerprints.text()).toBe(await readiness.text());
  });

  it.each([
    ['the operator secret in the operator header', { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' }],
    ['the operator secret in the read header', { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'test-operator-secret' }],
    ['the read secret in the operator header', { [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-secret-fingerprint-read-secret' }],
  ])('refuses %s at the early guard while the operator routes still accept the operator secret', async (_case, credential) => {
    const base = deps();
    const getAuthenticatedUser = vi.fn(base.authPort.getAuthenticatedUser);
    const app = buildApp({ ...base, authPort: { ...base.authPort, getAuthenticatedUser } });
    const cookie = `${impersonationCookieName(base.secureCookies)}=untrusted-view-cookie`;
    const fingerprints = await app.request(API_PATHS.secretFingerprints, { headers: { cookie, ...credential } });
    const wrong = await app.request(API_PATHS.secretFingerprints, { headers: { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'wrong-read-secret' } });
    expect(fingerprints.status).toBe(401);
    expect(await fingerprints.text()).toBe(await wrong.text());
    expect(getAuthenticatedUser).not.toHaveBeenCalled();
    const readiness = await app.request(API_PATHS.operatorTenantReadiness.replace(':slug', 'acme'), {
      headers: { cookie, [SCHEDULER_OPERATOR_SECRET_HEADER]: 'test-operator-secret' },
    });
    expect(readiness.status).not.toBe(401);
    expect(getAuthenticatedUser).toHaveBeenCalled();
  });

  it('rejects the matching read secret at the early guard when the deployment configured none', async () => {
    const base = deps();
    const getAuthenticatedUser = vi.fn(base.authPort.getAuthenticatedUser);
    const app = buildApp({ ...base, secretFingerprintReadSecret: undefined, authPort: { ...base.authPort, getAuthenticatedUser } });
    const response = await app.request(API_PATHS.secretFingerprints, {
      headers: {
        cookie: `${impersonationCookieName(base.secureCookies)}=untrusted-view-cookie`,
        [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'test-secret-fingerprint-read-secret',
      },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'unauthorized', message: 'Invalid operator secret' } });
    expect(getAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('serves the composed fingerprints to the read secret without a session', async () => {
    const app = buildApp(deps());
    const response = await app.request(API_PATHS.secretFingerprints, {
      headers: { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: 'test-secret-fingerprint-read-secret' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        secrets: [
          { name: 'CRON_SECRET', set: true, fingerprint: '0123456789abcdef' },
          { name: 'SMTP_PASSWORD', set: false, fingerprint: null },
        ],
      },
    });
  });
});


it.each([undefined, 'wrong-operator-secret'])('rejects operator authentication before resolving an impersonation cookie', async (secret) => {
  const base = deps();
  const getAuthenticatedUser = vi.fn(base.authPort.getAuthenticatedUser);
  const findBySlug = vi.fn(base.tenants.findBySlug);
  const app = buildApp({
    ...base,
    authPort: { ...base.authPort, getAuthenticatedUser },
    tenants: { ...base.tenants, findBySlug },
  });
  const headers = {
    cookie: `${impersonationCookieName(base.secureCookies)}=untrusted-view-cookie`,
    ...(secret === undefined ? {} : { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }),
  };
  expect((await app.request(API_PATHS.operatorTenantProvision, { method: 'POST', headers, body: '{}' })).status).toBe(401);
  expect((await app.request(API_PATHS.operatorErasureBackfill, { method: 'POST', headers, body: '{}' })).status).toBe(401);
  expect((await app.request(API_PATHS.operatorTenantReadiness.replace(':slug', 'acme'), { headers })).status).toBe(401);
  expect((await app.request(API_PATHS.secretFingerprints, { headers })).status).toBe(401);
  expect(getAuthenticatedUser).not.toHaveBeenCalled();
  expect(findBySlug).not.toHaveBeenCalled();
});

describe('public surveys', () => {
  const fixture = (memberId: string | null = null) => {
    const appDeps = deps({ authenticated: true, domains: [tenantDomainFixture({ id: 'survey-domain', tenantId: acme.id, domain: 'feedback.example.test', verified: true })] });
    const survey: Survey = {
      id: 'survey-feedback', tenantId: acme.id, title: 'Audience feedback', question: 'How was your experience?', slug: 'feedback', type: 'nps', commentEnabled: true, commentPrompt: 'Tell us more', active: true,
      endings: [{ min: 0, max: 6, body: 'We appreciate your feedback.' }, { min: 7, max: 8, body: 'Thank you.' }, { min: 9, max: 10, body: '**Thank you!**' }],
      token: 'survey-token', revision: 1, createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z',
    };
    const submit = vi.fn<SurveyRepository['submit']>().mockResolvedValue(ok(undefined));
    appDeps.surveys = {
      clock: appDeps.clock, ids: appDeps.ids, tokens: { nextToken: () => 'next-survey-token' },
      surveys: {
        list: async () => [survey], findById: async (tenantId, id) => tenantId === survey.tenantId && id === survey.id ? survey : null,
        findBySlug: async (tenantId, slug) => tenantId === survey.tenantId && slug === survey.slug ? survey : null,
        save: async (_tenantId, value) => ok(value), delete: async () => true, submit, responses: async () => [], exportResponses: async () => [], distribution: async () => [],
      },
    };
    if (memberId !== null) {
      appDeps.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session', userId: 'respondent', email: 'respondent@example.test', name: 'Respondent', emailVerified: true, image: null });
      appDeps.tenantAccess.findMember = async (tenantId, userId) => tenantId === acme.id && userId === 'respondent' ? memberSchema.parse({ id: memberId, tenantId, userId, email: 'respondent@example.test', displayName: 'Respondent', tags: [], marketingConsents: {}, externalCustomerIds: {}, deletedAt: null, createdAt: survey.createdAt }) : null;
    }
    const headers = { host: 'acme.localhost', 'content-type': 'application/json' };
    const payload = { score: 9, comment: 'Helpful', token: survey.token, website: '' };
    return { appDeps, survey, submit, headers, payload };
  };

  it('publishes only active survey fields on workspace subdomains and custom domains', async () => {
    const { appDeps, survey, headers } = fixture();
    const app = buildApp(appDeps);
    const response = await app.request('/api/public/surveys/feedback', { headers });
    expect(response.status).toBe(200);
    expect((await app.request('/api/public/surveys/feedback', { headers: { host: 'feedback.example.test' } })).status).toBe(200);
    const json: unknown = await response.json();
    expect(json).toMatchObject({ ok: true, data: { survey: { question: survey.question, token: survey.token } } });
    expect(JSON.stringify(json)).not.toContain('Audience feedback');
    expect(JSON.stringify(json)).not.toContain('endings');
    const inactive = { ...survey, active: false };
    if (appDeps.surveys !== undefined) appDeps.surveys.surveys.findBySlug = async () => inactive;
    expect((await app.request('/api/public/surveys/feedback', { headers })).status).toBe(404);
  });

  it.each([null, 'member-respondent'])('stores the authenticated workspace member or anonymous identity: %s', async (memberId) => {
    const { appDeps, submit, headers, payload } = fixture(memberId);
    const response = await buildApp(appDeps).request('/api/public/surveys/feedback/submit', { method: 'POST', headers, body: JSON.stringify({ ...payload, memberId: 'untrusted-member' }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { endingHtml: '<p><strong>Thank you!</strong></p>\n' } });
    expect(submit).toHaveBeenCalledWith(acme.id, expect.anything(), expect.objectContaining({ memberId, score: 9, comment: 'Helpful' }));
    const recorded = submit.mock.calls[0]?.[2];
    expect(recorded).not.toHaveProperty('ip');
    expect(recorded).not.toHaveProperty('userAgent');
  });

  it.each(['bannedAt', 'deletedAt'] as const)('accepts a signed-in visitor with %s membership anonymously', async (field) => {
    const { appDeps, survey, submit, headers, payload } = fixture('member-respondent');
    const findMember = appDeps.tenantAccess.findMember;
    appDeps.tenantAccess.findMember = async (tenantId, userId) => {
      const member = await findMember(tenantId, userId);
      return member === null ? null : { ...member, [field]: survey.createdAt };
    };
    const response = await buildApp(appDeps).request('/api/public/surveys/feedback/submit', { method: 'POST', headers, body: JSON.stringify(payload) });
    expect(response.status).toBe(200);
    expect(submit).toHaveBeenCalledWith(acme.id, expect.anything(), expect.objectContaining({ memberId: null }));
  });

  it('parses results pagination and enforces staff capabilities', async () => {
    const { appDeps, headers } = fixture();
    const responses = vi.fn<SurveyRepository['responses']>().mockResolvedValue([]);
    if (appDeps.surveys !== undefined) appDeps.surveys.surveys.responses = responses;
    const owner = scopedApp('owner', { overrides: appDeps.surveys === undefined ? {} : { surveys: appDeps.surveys } });
    const result = await owner.request('/api/surveys/survey-feedback/results?page=2&pageSize=10', { headers });
    expect(result.status).toBe(200);
    expect(responses).toHaveBeenCalledWith(acme.id, 'survey-feedback', 10, 10);
    expect((await owner.request('/api/surveys/survey-feedback/results?page=invalid', { headers })).status).toBe(400);
    const member = scopedApp('member', { overrides: appDeps.surveys === undefined ? {} : { surveys: appDeps.surveys } });
    expect((await member.request('/api/surveys', { headers })).status).toBe(403);
    expect((await member.request('/api/surveys/survey-feedback', { method: 'DELETE', headers })).status).toBe(403);
    expect((await owner.request('/api/surveys/preview', { method: 'POST', headers, body: JSON.stringify({ body: '**Thank you**<script>alert(1)</script>' }) })).status).toBe(200);
  });

  it('rejects unknown surveys and tenant mismatches without recording a response', async () => {
    const { appDeps, submit, headers, payload } = fixture();
    const app = buildApp(appDeps);
    expect((await app.request('/api/public/surveys/unknown/submit', { method: 'POST', headers, body: JSON.stringify(payload) })).status).toBe(404);
    expect((await app.request('/api/public/surveys/feedback/submit', { method: 'POST', headers: { ...headers, host: 'globex.localhost' }, body: JSON.stringify(payload) })).status).toBe(404);
    expect(submit).not.toHaveBeenCalled();
  });

  it('enforces the public write limiter before recording a response', async () => {
    const { appDeps, submit, headers, payload } = fixture();
    appDeps.rateLimitBuckets.claim = async () => false;
    const response = await buildApp(appDeps).request('/api/public/surveys/feedback/submit', { method: 'POST', headers, body: JSON.stringify(payload) });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).not.toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it('discards honeypots and blocks stale tokens, oversized comments and signed-in foreign origins', async () => {
    const { appDeps, submit, headers, payload } = fixture('member-respondent');
    const app = buildApp(appDeps);
    for (const [body, expected] of [[{ ...payload, website: 'bot' }, 200], [{ ...payload, token: 'stale' }, 400], [{ ...payload, comment: 'x'.repeat(2001) }, 400]] as const) {
      expect((await app.request('/api/public/surveys/feedback/submit', { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(expected);
    }
    expect((await app.request('/api/public/surveys/feedback/submit', { method: 'POST', headers: { ...headers, cookie: 'session=signed-in', origin: 'https://untrusted.example.test' }, body: JSON.stringify(payload) })).status).toBe(403);
    expect(submit).not.toHaveBeenCalled();
  });
});


const simulatedBundleApp = (couponScope: 'all' | 'first-only' = 'all', couponPercent = 10, surfaces?: SurfaceScenario) => {
  const products: Product[] = [
    { ...product({ id: 'print', tenantId: acme.id, title: 'Printed item', published: true }), type: 'physical', priceCents: 1050, vatRate: 5 },
    { ...product({ id: 'digital', tenantId: acme.id, title: 'Digital item', published: true }), type: 'digital_download', priceCents: 1080, vatRate: 8 },
  ];
  const members: Member[] = [];
  const base = deps({ products, members, ...(surfaces === undefined ? {} : { surfaces }) });
  const orders: Order[] = [];
  const grants: ProductGrant[] = [];
  const snapshots = new Map<string, CheckoutSnapshot>();
  const couponSessions = new Map<string, CouponCheckoutSession>();
  const now = base.clock.nowIso();
  const link = salesLinkSchema.parse({ id: 'bundle-link', tenantId: acme.id, slug: 'bundle', title: 'Complete bundle', heading: 'Complete bundle', productIds: products.map((item) => item.id), active: true, revision: 1, createdAt: now, updatedAt: now });
  const coupon = couponSchema.parse({ id: 'coupon', tenantId: acme.id, code: 'BUNDLE', kind: 'percent', value: couponPercent, scope: couponScope === 'all' ? { kind: 'all' } : { kind: 'products', productIds: ['print'] }, appliesTo: 'one_time', recurringDuration: 'first_invoice', startsAt: null, endsAt: null, maxRedemptions: null, maxRedemptionsPerMember: null, status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: now });
  base.devEndpoints = { simulatedPayments: true, exposeMagicLinks: false };
  base.salesLinks = { list: async () => [link], findById: async (tenantId, id) => tenantId === acme.id && id === link.id ? link : null, findBySlug: async () => link, save: async (_, next) => ok(next), delete: async () => ok(undefined) };
  base.prices.listActiveByProducts = async () => products.map((item) => ({ id: `price-${item.id}`, productId: item.id, tenantId: acme.id, amountCents: item.priceCents, currency: 'PLN', kind: 'one_time', interval: null, active: true, createdAt: now }));
  base.members.create = async (_, member) => { members.push(member); };
  base.members.findById = async (_, id) => members.find((member) => member.id === id) ?? null;
  base.grants.createGrant = async (_, grant) => { grants.push(grant); return true; };
  base.orders.create = async (_, order) => { orders.push(order); };
  base.enrollmentTransaction = { run: async (operation) => operation({
    members: base.members, grants: base.grants, emailOutbox: { ...base.emailOutbox, hasPurchaseConfirmation: async () => false },
  }) };
  base.paymentRefunds.findOrderByProviderObjectIds = async (_, providerIds) => orders.find((order) => order.providerObjectIds['checkoutSession'] === providerIds['checkoutSession']) ?? null;
  base.checkoutSnapshots = {
    markProviderPending: async () => undefined,
    findByProviderSession: async () => null,
    create: async (_, snapshot) => { snapshots.set(snapshot.id, snapshot); },
    attachProviderSession: async (tenantId, id, providerSessionId) => {
      const snapshot = snapshots.get(id);
      if (snapshot?.tenantId === tenantId) snapshot.providerSessionId = providerSessionId;
    },
    findById: async (_, id) => snapshots.get(id) ?? null,
  };
  base.coupons = { findByCode: async () => coupon, findById: async () => coupon, cacheStripeIds: async () => coupon, create: async () => coupon, archive: async () => coupon };
  base.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async (_, input) => { orders.push(input.order); return true; } };
  base.couponCheckoutSessions = { create: async (_, session) => { couponSessions.set(session.id, session); }, attachProviderSession: async () => undefined, findById: async (_, id) => couponSessions.get(id) ?? null };
  base.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
  return { app: buildApp(base), base, salesLinks: base.salesLinks, link, products, orders, grants, snapshots, couponSessions };
};

it.each([undefined, 'BUNDLE'])('simulates the full sales link through the HTTP route with coupon %s', async (couponCode) => {
  const h = simulatedBundleApp();
  const response = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', invoiceRequested: true, email: 'buyer@example.test', ...(couponCode === undefined ? {} : { couponCode }) });
  expect(await response.json()).toMatchObject({ ok: true, data: { productId: 'print', alreadyOwned: false, orderId: expect.any(String) } });
  expect(response.status).toBe(200);
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ salesLinkId: 'bundle-link', invoiceRequested: true, amountCents: couponCode === undefined ? 2130 : 1917, discountCents: couponCode === undefined ? 0 : 213, lines: [{ productId: 'print', grossCents: 1050, vatRate: 5, issuedCount: 0 }, { productId: 'digital', grossCents: 1080, vatRate: 8 }] });
  expect(h.grants.map((grant) => grant.productId)).toEqual(['digital']);
  if (couponCode !== undefined) {
    expect([...h.couponSessions.values()]).toMatchObject([{ originalCents: 2130, finalCents: 1917 }]);
    expect([...h.snapshots.values()]).toMatchObject([{ salesLinkId: 'bundle-link', lines: [{ productId: 'print' }, { productId: 'digital' }] }]);
  }
});

it.each([false, true])('previews and applies coupons in the selected currency with sales link %s', async (salesLink) => {
  const h = simulatedBundleApp();
  const selection = { productId: 'print', ...(salesLink ? { salesLinkSlug: h.link.slug } : {}) };
  const originalCents = salesLink ? 3130 : 1550;
  const percentFinalCents = Math.round(originalCents * 0.9);
  const amountFinalCents = originalCents - 600;
  const now = h.base.clock.nowIso();
  const prices = h.base.prices.listActiveByProducts;
  h.base.prices.listActiveByProducts = async (tenantId, productIds) => (await prices(tenantId, productIds)).flatMap((price) => [
    price,
    { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: price.amountCents + 500 },
  ]);
  h.base.prices.findById = async (tenantId, priceId) => (await h.base.prices.listActiveByProducts(tenantId, ['print', 'digital'])).find((price) => price.id === priceId) ?? null;
  const coupon = (id: string, code: string, kind: 'percent' | 'amount', value: number, currency?: string) => couponSchema.parse({
    id, tenantId: acme.id, code, kind, value, ...(currency === undefined ? {} : { currency }), scope: { kind: 'all' }, appliesTo: 'one_time', recurringDuration: 'first_invoice', startsAt: null, endsAt: null,
    maxRedemptions: null, maxRedemptionsPerMember: null, status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: now,
  });
  const coupons = {
    EUR_PERCENT: coupon('coupon-eur-percent', 'EUR_PERCENT', 'percent', 10),
    EUR_AMOUNT: coupon('coupon-eur-amount', 'EUR_AMOUNT', 'amount', 600, 'EUR'),
    PLN_AMOUNT: coupon('coupon-pln-amount', 'PLN_AMOUNT', 'amount', 600, 'PLN'),
  };
  if (h.base.coupons === undefined) throw new Error('Coupon repository is not configured');
  h.base.coupons.findByCode = async (_tenantId, code) => Object.entries(coupons).find(([key]) => key === code)?.[1] ?? null;
  const responseBodySchema = z.object({
    ok: z.boolean(),
    data: z.object({ breakdown: z.object({ originalCents: z.number(), finalCents: z.number(), currency: z.string() }).optional() }).optional(),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
  });
  const check = async (couponCode: string, currency?: 'EUR') => {
    const response = await h.app.request(API_PATHS.couponCheckoutValidation, {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ ...selection, couponCode, ...(currency === undefined ? {} : { currency }) }),
    });
    return { status: response.status, body: responseBodySchema.parse(await response.json()) };
  };
  expect(await check('EUR_PERCENT', 'EUR')).toMatchObject({ status: 200, body: { data: { breakdown: { originalCents, finalCents: percentFinalCents, currency: 'EUR' } } } });
  expect(await check('EUR_AMOUNT', 'EUR')).toMatchObject({ status: 200, body: { data: { breakdown: { originalCents, finalCents: amountFinalCents, currency: 'EUR' } } } });
  expect(await check('PLN_AMOUNT', 'EUR')).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation', message: 'Coupon cannot be applied' } } });
  const defaultOriginal = salesLink ? 2130 : 1050;
  expect(await check('EUR_PERCENT')).toMatchObject({ status: 200, body: { data: { breakdown: { originalCents: defaultOriginal, finalCents: Math.round(defaultOriginal * 0.9), currency: 'PLN' } } } });
  const purchased = await purchase(h.app, { host: 'acme.localhost' }, { ...selection, currency: 'EUR', couponCode: 'EUR_AMOUNT', email: 'buyer@example.test' });
  expect(purchased.status).toBe(200);
  expect(h.orders).toMatchObject([{ amountCents: amountFinalCents, currency: 'EUR' }]);
});

it('stores per-unit line discounts through simulated coupon payment', async () => {
  const h = simulatedBundleApp('first-only');
  if (h.base.coupons === undefined) throw new Error('Missing coupon repository');
  const existing = await h.base.coupons.findByCode(acme.id, 'BUNDLE');
  if (existing === null) throw new Error('Missing coupon');
  const coupon = couponSchema.parse({ ...existing, kind: 'amount', value: 500, currency: 'PLN', scope: { kind: 'products', productIds: ['print'], mode: 'per_unit' } });
  h.base.coupons.findByCode = async () => coupon;
  h.base.coupons.findById = async () => coupon;
  const response = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', couponCode: 'BUNDLE' });
  expect(response.status).toBe(200);
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ amountCents: 1630, discountCents: 500 });
  expect(h.orders[0]?.lines?.map((line) => line.discountCents)).toEqual([500, undefined]);
  expect([...h.snapshots.values()][0]?.lines).toEqual(h.orders[0]?.lines);
  expect(h.orders[0]?.lines?.[1]).not.toHaveProperty('discountCents');
});

const simulatedShippedBundle = (couponPercent: number, amountCents: number, couponScope: 'all' | 'first-only' = 'all') => {
  const h = simulatedBundleApp(couponScope, couponPercent);
  const print = h.products.find((item) => item.id === 'print');
  if (print === undefined) throw new Error('Expected the printed item');
  print.deliveryMethod = 'shipping';
  h.base.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: acme.name, billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
    { id: 'courier', label: 'Courier', amountCents, freeFromCents: 2130, carrier: 'other', pickupPoint: 'none', active: true },
  ] });
  const stock = createStockRepositoryFake();
  stock.track(acme.id, 'print', 1);
  h.base.stock = stock.repository;
  return { ...h, stock, buy: () => purchase(h.app, { host: 'acme.localhost' }, {
    productId: 'print', salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'BUNDLE', shipping: { rateId: 'courier' },
  }) };
};

describe('coupon-unlocked delivery over HTTP', () => {
  const gatedApp = async (scenario: string) => {
    const h = simulatedShippedBundle(10, 1499);
    const existing = await h.base.coupons?.findByCode(acme.id, 'BUNDLE');
    if (existing == null || h.base.coupons === undefined) throw new Error('Expected coupon');
    const coupon = { ...existing,
      ...(scenario === 'archived' ? { status: 'archived' as const } : {}),
      ...(scenario === 'email-required' ? { maxRedemptionsPerMember: 1 } : {}),
    };
    h.base.coupons.findByCode = async () => scenario === 'unknown' ? null : coupon;
    h.base.coupons.findById = async () => coupon;
    const stored = await h.base.tenants.findSettings(acme.id);
    if (stored === null) throw new Error('Expected settings');
    h.base.tenants.findSettings = async () => ({ ...stored, termsUrl: 'https://shop.example.test/terms', privacyUrl: 'https://shop.example.test/privacy', shippingRates: (stored.shippingRates ?? []).map((rate) => ({ ...rate, unlockedByCouponIds: [scenario === 'unlisted' ? 'other-coupon' : coupon.id] })) });
    h.base.payment.ensureCouponPromotion = async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion' });
    h.base.tenantSecrets.findByKey = async (tenantId, key) => ({ id: key, tenantId, key, ciphertext: 'cipher', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() });
    return h;
  };
  for (const path of ['public-single', 'public-sales-link', 'simulated'] as const) {
    it.each(['none', 'unknown', 'unlisted', 'archived', 'email-required', 'accepted'])(`${path} refuses a hidden delivery without a usable code: %s`, async (scenario) => {
      const h = await gatedApp(scenario);
      const response = await h.app.request(path === 'simulated' ? API_PATHS.devSimulatePurchase : API_PATHS.checkoutSession, {
        method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ productId: 'print', ...(path === 'public-single' ? {} : { salesLinkSlug: h.link.slug }),
          ...(scenario === 'email-required' ? {} : { email: 'buyer@example.test' }),
          ...(scenario === 'none' ? {} : { couponCode: 'BUNDLE' }), termsAccepted: true, shipping: { rateId: 'courier' } }),
      });
      expect(response.status).toBe(scenario === 'accepted' ? 200 : 400);
      if (scenario === 'accepted') {
        expect([...h.couponSessions.values()]).toMatchObject([{ couponId: 'coupon' }]);
        expect([...h.snapshots.values()]).toMatchObject([{ shipping: { rateId: 'courier' } }]);
        if (path === 'simulated') expect(h.orders).toMatchObject([{ couponId: 'coupon', shipping: { rateId: 'courier' } }]);
      } else {
        const body = await response.json();
        expect(body).toMatchObject({ ok: false, error: { code: 'validation' } });
        if (!(path === 'simulated' && scenario === 'email-required')) expect(body.error.message).toBe('The selected delivery option is not available');
        expect(h.couponSessions.size).toBe(0);
        expect(h.snapshots.size).toBe(0);
        expect(h.orders).toEqual([]);
      }
    });
  }
  it.each(['archived coupon', 'changed terms'])('refuses simulated delivery after reservation changes %s', async (scenario) => {
    const h = await gatedApp('accepted');
    const reserve = h.stock.repository.reserve;
    const coupons = h.base.coupons;
    if (coupons === undefined) throw new Error('Expected coupons');
    h.stock.repository.reserve = async (tenantId, input) => {
      const reserved = await reserve(tenantId, input);
      if (scenario === 'archived coupon') {
        const coupon = await coupons.findByCode(acme.id, 'BUNDLE');
        if (coupon === null) throw new Error('Expected coupon');
        coupons.findByCode = async () => ({ ...coupon, status: 'archived' });
      } else {
        const settings = await h.base.tenants.findSettings(acme.id);
        if (settings === null) throw new Error('Expected settings');
        h.base.tenants.findSettings = async () => ({ ...settings, shippingRates: settings.shippingRates?.map((rate) => ({ ...rate, label: 'Changed delivery' })) });
      }
      return reserved;
    };
    const consent = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const response = await purchase(h.app, { host: 'acme.localhost' }, {
      productId: 'print', salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'BUNDLE', termsAccepted: true, shipping: { rateId: 'courier' },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'The selected delivery option is not available' } });
    expect(h.stock.events.map((event) => event.type)).toEqual(['reserved', 'released']);
    expect(h.stock.levels.get(acme.id, 'print')).toMatchObject({ reserved: 0 });
    expect(consent).not.toHaveBeenCalled();
    expect(h.couponSessions.size).toBe(0);
    expect(h.orders).toEqual([]);
  });

  it('uses the neutral foreign address on the simulated coupon route for a manual option excluding Poland', async () => {
    const h = await gatedApp('accepted');
    const stored = await h.base.tenants.findSettings(acme.id);
    if (stored === null) throw new Error('Expected settings');
    h.base.tenants.findSettings = async () => ({
      ...stored,
      shippingRates: (stored.shippingRates ?? []).map((rate) => ({ ...rate, shipsTo: ['GB'] })),
    });
    const response = await purchase(h.app, { host: 'acme.localhost' }, {
      productId: 'print', salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'BUNDLE', termsAccepted: true, shipping: { rateId: 'courier' },
    });
    expect(response.status).toBe(200);
    expect(h.orders).toMatchObject([{
      couponId: 'coupon',
      shipping: {
        rateId: 'courier',
        carrier: 'other',
        phone: '+442079460000',
        address: { country: 'GB', line1: 'Sample Road 1', city: 'Sample City', postalCode: '10000' },
      },
    }]);
  });

  it.each(['unchanged', 'gated', 'inactive', 'repriced'] as const)('rechecks simulated delivery without a code after reservation: %s', async (scenario) => {
    const h = simulatedShippedBundle(10, 1499);
    const reserve = h.stock.repository.reserve;
    h.stock.repository.reserve = async (tenantId, input) => {
      const reserved = await reserve(tenantId, input);
      const settings = await h.base.tenants.findSettings(acme.id);
      if (settings === null) throw new Error('Expected settings');
      if (scenario !== 'unchanged') {
        h.base.tenants.findSettings = async () => ({ ...settings, shippingRates: settings.shippingRates?.map((rate) => ({
          ...rate,
          ...(scenario === 'gated' ? { unlockedByCouponIds: ['coupon'] } : {}),
          ...(scenario === 'inactive' ? { active: false } : {}),
          ...(scenario === 'repriced' ? { amountCents: 1999 } : {}),
        })) });
      }
      return reserved;
    };
    const createMember = vi.spyOn(h.base.members, 'create');
    const response = await purchase(h.app, { host: 'acme.localhost' }, {
      productId: 'print', salesLinkId: h.link.id, email: 'buyer@example.test', shipping: { rateId: 'courier' },
    });
    if (scenario === 'unchanged') {
      expect(response.status).toBe(200);
      expect(h.orders).toMatchObject([{ shipping: { rateId: 'courier' } }]);
      return;
    }
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'The selected delivery option is not available' } });
    expect(createMember).not.toHaveBeenCalled();
    expect(h.orders).toEqual([]);
  });

  it.each(['digital single', 'digital cart', 'mixed cart'] as const)('projects coupon delivery only for shipped selections: %s', async (selection) => {
    const h = await gatedApp('accepted');
    const digitalId = '00000000-0000-4000-8000-000000000001';
    const printId = '00000000-0000-4000-8000-000000000002';
    for (const product of h.products) product.id = product.id === 'digital' ? digitalId : printId;
    const response = await h.app.request(API_PATHS.couponCheckoutValidation, {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ couponCode: 'BUNDLE', ...(selection === 'digital single'
        ? { productId: digitalId }
        : { lines: [{ productId: digitalId, quantity: 1 }, ...(selection === 'mixed cart' ? [{ productId: printId, quantity: 1 }] : [])] }) }),
    });
    expect(response.status).toBe(200);
    const packet = await response.json();
    expect(packet).toMatchObject({ ok: true, data: { breakdown: { couponId: 'coupon' } } });
    if (selection === 'mixed cart') {
      expect(packet.data.unlockedShippingRates).toEqual([{ id: 'courier', label: 'Courier', amountCents: 1499, freeFromCents: 2130, carrier: 'other', pickupPoint: 'none' }]);
    } else {
      expect(packet.data).not.toHaveProperty('unlockedShippingRates');
    }
  });

  it('hides gates from anonymous lists and returns only public unlocked rates after successful coupon validation', async () => {
    const h = await gatedApp('accepted');
    for (const path of [API_PATHS.publicPaymentConfig, API_PATHS.publicOffer]) {
      const response = await h.app.request(path, { headers: { host: 'acme.localhost' } });
      expect(await response.json()).toMatchObject({ ok: true, data: { shippingRates: [] } });
    }
    const response = await h.app.request(API_PATHS.couponCheckoutValidation, { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'print', couponCode: 'BUNDLE' }) });
    expect(response.status).toBe(200);
    const packet = await response.json();
    expect(packet).toMatchObject({ ok: true, data: { unlockedShippingRates: [{ id: 'courier' }] } });
    expect(packet.data.unlockedShippingRates[0]).not.toHaveProperty('unlockedByCouponIds');
    expect(packet.data.unlockedShippingRates[0]).not.toHaveProperty('code');
    const coupons = h.base.coupons;
    const coupon = await coupons?.findByCode(acme.id, 'BUNDLE');
    if (coupon == null || coupons === undefined) throw new Error('Expected coupon');
    coupons.findByCode = async () => ({ ...coupon, maxRedemptionsPerMember: 1 });
    const needsEmail = await h.app.request(API_PATHS.couponCheckoutValidation, { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'print', couponCode: 'BUNDLE' }) });
    expect(needsEmail.status).toBe(400);
    expect(await needsEmail.json()).not.toHaveProperty('data.unlockedShippingRates');
  });

  it.each([
    ['single', 'signed-in'], ['single', 'test session'], ['single', 'other workspace test session'],
    ['cart', 'signed-in'], ['cart', 'test session'], ['cart', 'other workspace test session'],
  ] as const)('validates a coupon for a signed-in staff request without writing members: %s, %s', async (shape, actor) => {
    const h = await gatedApp('accepted');
    const digitalId = '00000000-0000-4000-8000-000000000001';
    const printId = '00000000-0000-4000-8000-000000000002';
    for (const product of h.products) product.id = product.id === 'digital' ? digitalId : printId;
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'staff-user', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null });
    h.base.tenantAccess.findStaffGrant = async () => ({ tenant: acme, staffRole: 'admin' as const, source: 'direct' as const });
    const decrypt = h.base.secretCrypto.decrypt;
    h.base.secretCrypto.decrypt = (stored) => stored.iv === 'session-iv' ? ok(stored.ciphertext) : decrypt(stored);
    const payload = { userId: 'staff-user', tenantId: actor === 'other workspace test session' ? 'another-tenant' : acme.id, expiresAt: Date.parse(h.base.clock.nowIso()) + 60_000 };
    const testCookie = `together_stripe_test=${encodeURIComponent(JSON.stringify({ ciphertext: JSON.stringify(payload), iv: 'session-iv', authTag: 'tag' }))}`;
    const createMember = vi.spyOn(h.base.members, 'create');
    const updateEmail = vi.spyOn(h.base.members, 'updateEmail');
    const response = await h.app.request(API_PATHS.couponCheckoutValidation, {
      method: 'POST',
      headers: { host: 'acme.localhost', 'content-type': 'application/json', cookie: actor === 'signed-in' ? 'session=1' : `session=1; ${testCookie}` },
      body: JSON.stringify({ couponCode: 'BUNDLE', ...(shape === 'single'
        ? { productId: printId }
        : { lines: [{ productId: digitalId, quantity: 1 }, { productId: printId, quantity: 1 }] }) }),
    });
    expect(response.status).toBe(200);
    const packet = await response.json();
    if (actor === 'test session') {
      expect(packet.data).not.toHaveProperty('unlockedShippingRates');
    } else {
      expect(packet).toMatchObject({ ok: true, data: { unlockedShippingRates: [{ id: 'courier' }] } });
    }
    expect(createMember).not.toHaveBeenCalled();
    expect(updateEmail).not.toHaveBeenCalled();
  });
});

it.each([
  { couponPercent: 100, shippingCents: 1499, netCents: 1219, vatCents: 280, payableCents: 0, discountCents: 2130 },
  { couponPercent: 10, shippingCents: 0, netCents: 0, vatCents: 0, payableCents: 1917, discountCents: 213 },
])('records the correct threshold delivery after a $couponPercent% coupon in a simulated purchase', async ({ couponPercent, shippingCents, netCents, vatCents, payableCents, discountCents }) => {
  const h = simulatedShippedBundle(couponPercent, 1499);
  const response = await h.buy();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { orderId: expect.any(String) } });
  expect([...h.couponSessions.values()]).toMatchObject([{ originalCents: 2130, discountCents, finalCents: payableCents }]);
  const [snapshot] = h.snapshots.values();
  expect(snapshot?.shipping).toMatchObject({ rateId: 'courier', amountCents: shippingCents });
  expect(snapshot?.lines.at(-1)).toMatchObject({ productType: 'shipping', grossCents: shippingCents });
  expect(h.orders).toMatchObject([{
    provider: 'simulated', amountCents: payableCents + shippingCents, discountCents, shipping: { amountCents: shippingCents },
  }]);
  expect(h.orders[0]?.lines?.at(-1)).toMatchObject({ productType: 'shipping', grossCents: shippingCents, netCents, vatCents });
  expect(h.stock.events.map((event) => event.type)).toEqual(['reserved', 'committed']);
});

it('refuses a product-scoped coupon on a shipped bundle that meets the threshold', async () => {
  const h = simulatedShippedBundle(10, 1499, 'first-only');
  const response = await h.buy();
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Coupon cannot be applied' } });
  expect(h.snapshots.size).toBe(0);
  expect(h.couponSessions.size).toBe(0);
  expect(h.orders).toHaveLength(0);
});

it('refuses a full coupon with a zero base delivery fee before recording a simulated purchase', async () => {
  const h = simulatedShippedBundle(100, 0);
  const response = await h.buy();
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: 'Delivery is not available for free orders' } });
  expect(h.snapshots.size).toBe(0);
  expect(h.couponSessions.size).toBe(0);
  expect(h.orders).toHaveLength(0);
  expect(h.stock.events).toEqual([]);
});

it('asks the carrier once for the parcel locker of a simulated purchase through the HTTP route', async () => {
  const h = simulatedBundleApp();
  const print = h.products.find((item) => item.id === 'print');
  if (print === undefined) throw new Error('Expected the printed item');
  print.deliveryMethod = 'shipping';
  h.base.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: acme.name, billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
    { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true },
  ] });
  const directory = createPickupPointDirectoryFake();
  h.base.pickupPoints = directory;
  const missingPhone = await purchase(h.app, { host: 'acme.localhost' }, {
    productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test',
    shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'waw01m' } },
  });
  expect(await missingPhone.json()).toMatchObject({ ok: false, error: { code: 'locker_phone_invalid' } });
  expect(h.orders).toHaveLength(0);
  const response = await purchase(h.app, { host: 'acme.localhost' }, {
    productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test',
    shipping: { rateId: 'locker', phone: '+48 500 000 000', pickupPoint: { provider: 'inpost', code: 'waw01m' } },
  });
  expect(await response.json()).toMatchObject({ ok: true, data: { orderId: expect.any(String) } });
  expect(directory.lookups).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ shipping: { pickupPoint: { code: 'WAW01M', name: 'Next to the main entrance' } } });
});

it.each(['consent capture', 'coupon session'] as const)('releases the simulated coupon stock hold when the %s write fails', async (stage) => {
  const h = simulatedBundleApp();
  const stock = createStockRepositoryFake();
  stock.track(acme.id, 'print', 1);
  const release = vi.spyOn(stock.repository, 'release');
  h.base.stock = stock.repository;
  if (stage === 'consent capture') h.base.checkoutConsentCaptures.create = async () => { throw new Error('Consent storage unavailable'); };
  else if (h.base.couponCheckoutSessions !== undefined) h.base.couponCheckoutSessions.create = async () => { throw new Error('Coupon storage unavailable'); };
  const response = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', couponCode: 'BUNDLE' });
  expect(response.status).toBe(500);
  expect(release).toHaveBeenCalledOnce();
  expect(stock.levels.get(acme.id, 'print')).toMatchObject({ onHand: 1, reserved: 0 });
  expect(h.orders).toHaveLength(0);
});

it.each(['consent capture', 'coupon session'] as const)('surfaces the %s write failure when releasing the simulated coupon stock hold fails too', async (stage) => {
  const h = simulatedBundleApp();
  const stock = createStockRepositoryFake();
  stock.track(acme.id, 'print', 1);
  const release = vi.spyOn(stock.repository, 'release').mockRejectedValueOnce(new Error('Stock storage unavailable'));
  const logger = { error: vi.fn(), warn: vi.fn() };
  h.base.stock = stock.repository;
  h.base.logger = logger;
  const original = new Error(`The ${stage} storage is unavailable`);
  if (stage === 'consent capture') h.base.checkoutConsentCaptures.create = async () => { throw original; };
  else if (h.base.couponCheckoutSessions !== undefined) h.base.couponCheckoutSessions.create = async () => { throw original; };
  const surfaced: unknown[] = [];
  const app = new Hono<AppVars>();
  app.onError((error) => { surfaced.push(error); return new Response(null, { status: 500 }); });
  registerInternalRoutes(app, h.base);
  const response = await app.request(API_PATHS.devSimulatePurchase, {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'acme.localhost' },
    body: JSON.stringify({ productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', couponCode: 'BUNDLE' }),
  });
  expect(response.status).toBe(500);
  expect(surfaced).toEqual([original]);
  expect(release).toHaveBeenCalledOnce();
  expect(logger.error).toHaveBeenCalledWith('[checkout] cleanup after a failed checkout failed: Stock storage unavailable');
  expect(h.orders).toHaveLength(0);
});

it('returns the simulated coupon fulfilment failure and logs the release failure when releasing the hold throws', async () => {
  const h = simulatedBundleApp();
  const stock = createStockRepositoryFake();
  stock.track(acme.id, 'print', 1);
  const release = vi.spyOn(stock.repository, 'release').mockRejectedValueOnce(new Error('Stock storage unavailable'));
  const logger = { error: vi.fn(), warn: vi.fn() };
  h.base.stock = stock.repository;
  h.base.logger = logger;
  if (h.base.checkoutSnapshots !== undefined) h.base.checkoutSnapshots.findById = async () => null;
  const response = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', couponCode: 'BUNDLE' });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Checkout snapshot not found' } });
  expect(release).toHaveBeenCalledOnce();
  expect(logger.error).toHaveBeenCalledWith('[checkout] cleanup after a failed checkout failed: Stock storage unavailable');
  expect(h.orders).toHaveLength(0);
});

it('rejects a simulated bundle coupon that applies only to the first product', async () => {
  const h = simulatedBundleApp('first-only');
  const response = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', couponCode: 'BUNDLE' });
  expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Coupon cannot be applied' } });
  expect(h.orders).toHaveLength(0);
  expect(h.grants).toHaveLength(0);
  expect(h.snapshots.size).toBe(0);
});


describe('public sales-link read CORS', () => {
  const headers = { host: 'acme.localhost', origin: 'https://studio.example.com' };

  it('allows anonymous cross-origin GET and only GET preflights on the declared read route', async () => {
    const h = simulatedBundleApp();
    h.base.salesLinkManagement = { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
    const response = await h.app.request('/api/public/sales-links/bundle', { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
    expect(envelopeSchema(salesLinkContracts.getPublicSalesLink.output).parse(await response.json()).ok).toBe(true);

    const preflight = await h.app.request('/api/public/sales-links/bundle', {
      method: 'OPTIONS',
      headers: { ...headers, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-tenant, if-none-match' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('x-tenant, content-type, if-none-match');
    expect(preflight.headers.get('access-control-max-age')).toBe('60');
    expect(preflight.headers.has('access-control-allow-credentials')).toBe(false);
    expect(publicRouteManifestEntry({ path: API_PATHS.getPublicSalesLink, method: 'OPTIONS' })).toMatchObject({ mutating: false });
    expect(publicRouteManifestEntry({ path: API_PATHS.getPublicSalesLink, method: 'POST' })).toBeUndefined();
  });

  it('keeps the existing public preflight methods and headers unchanged', async () => {
    const app = buildApp(deps());
    for (const [path, method] of [
      [API_PATHS.publicOffer, 'GET'],
      [API_PATHS.publicPaymentConfig, 'GET'],
      [API_PATHS.publicCheckoutSessionStatus, 'GET'],
      [API_PATHS.checkoutSession, 'POST'],
    ] as const) {
      const response = await app.request(path, { method: 'OPTIONS', headers: { ...headers, 'access-control-request-method': method } });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-methods')).toBe(`${method}, OPTIONS`);
      expect(response.headers.get('access-control-allow-headers')).toBe('x-tenant, content-type, if-none-match');
      expect(response.headers.has('access-control-allow-credentials')).toBe(false);
    }
  });

  it('does not expose the direct checkout POST cross-origin', async () => {
    const app = buildApp(deps());
    for (const method of ['OPTIONS', 'POST']) {
      const response = await app.request('/api/public/sales-links/bundle/checkout', {
        method,
        headers: { ...headers, 'content-type': 'application/json', 'access-control-request-method': 'POST' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      });
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
      expect(response.headers.has('access-control-allow-credentials')).toBe(false);
    }
  });
});

it('exposes only public sales-link fields and accepts its slug for checkout', async () => {
  const h = simulatedBundleApp();
  h.base.salesLinkManagement = { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
  const response = await h.app.request('/api/public/sales-links/bundle', { headers: { host: 'acme.localhost' } });
  const body = envelopeSchema(salesLinkContracts.getPublicSalesLink.output).parse(await response.json());
  if (!body.ok) throw new Error(body.error.message);
  expect(body.data.salesLink).toEqual({ slug: 'bundle', heading: 'Complete bundle', description: '', validFrom: null, validTo: null, variantGroup: null, variantLabel: null, coverUrl: null });
  expect(response.headers.has('etag')).toBe(false);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const raw = await h.app.request('/api/public/sales-links/bundle', { headers: { host: 'acme.localhost' } });
  expect((await raw.json()).data.salesLink).toEqual(body.data.salesLink);
  const purchaseResponse = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test' });
  expect(purchaseResponse.status).toBe(200);
  expect(h.orders[0]?.salesLinkId).toBe('bundle-link');
});

it('revalidates listed sales links by revision and validity boundaries before reading their products', async () => {
  const h = simulatedBundleApp();
  let link = { ...h.link, listed: true, validFrom: '2026-10-08T12:00:00.000Z', validTo: '2026-10-08T14:00:00.000Z' };
  let now = '2026-10-08T11:00:00.000Z';
  const findByIds = vi.fn(h.base.products.findByIds);
  const findBySlug = vi.fn(async () => link);
  h.base.clock.nowIso = () => now;
  h.base.salesLinkManagement = { salesLinks: { ...h.salesLinks, list: async () => [link], findBySlug }, products: { ...h.base.products, findByIds }, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
  const headers = { host: 'acme.localhost' };
  const before = await requestPublicOffer(h.app, headers);
  expect((await before.json()).data.salesLinks).toEqual([]);
  now = link.validFrom;
  const first = await requestPublicOffer(h.app, { ...headers, 'if-none-match': before.headers.get('etag') ?? '' });
  expect(first.status).toBe(200);
  expect((await first.json()).data.salesLinks).toMatchObject([{ slug: link.slug, variantGroup: null, variantLabel: null, coverUrl: null, soldOut: false, available: null }]);
  const etag = first.headers.get('etag') ?? '';
  const reads = findByIds.mock.calls.length;
  const second = await requestPublicOffer(h.app, { ...headers, 'if-none-match': etag });
  expect(second.status).toBe(304);
  expect(findByIds).toHaveBeenCalledTimes(reads);
  expect(findBySlug).not.toHaveBeenCalled();
  const presentation = { variantGroup: 'volumes', variantLabel: 'Volume 1', coverUrl: '/api/public/assets/product-cover/volume-1.png' };
  link = { ...link, ...presentation, revision: 2, heading: 'Updated bundle' };
  const changed = await requestPublicOffer(h.app, { ...headers, 'if-none-match': etag });
  expect(changed.status).toBe(200);
  expect((await changed.json()).data.salesLinks).toMatchObject([{ slug: link.slug, heading: 'Updated bundle', ...presentation }]);
  const offer = await h.app.request(`/api/public/sales-links/${link.slug}`, { headers });
  expect(offer.status).toBe(200);
  expect(await offer.json()).toMatchObject({ data: { salesLink: presentation } });
  now = link.validTo;
  const expired = await requestPublicOffer(h.app, { ...headers, 'if-none-match': changed.headers.get('etag') ?? '' });
  expect(expired.status).toBe(200);
  expect((await expired.json()).data.salesLinks).toEqual([]);
});

it('changes the offer ETag when stock of a listed link product sold only through links changes', async () => {
  const h = simulatedBundleApp();
  const print = h.products.find((item) => item.id === 'print');
  if (print === undefined) throw new Error('Missing bundle product');
  print.salesChannel = 'sales_links_only';
  const stock = createStockRepositoryFake();
  stock.track(acme.id, 'print', 2);
  h.base.stock = stock.repository;
  const link = { ...h.link, listed: true };
  h.base.salesLinkManagement = { salesLinks: { ...h.salesLinks, list: async () => [link] }, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids, stock: stock.repository };
  const headers = { host: 'acme.localhost' };
  const first = await requestPublicOffer(h.app, headers);
  expect(first.status).toBe(200);
  expect((await first.json()).data.salesLinks).toMatchObject([{ slug: link.slug, soldOut: false, available: 2 }]);
  const now = h.base.clock.nowIso();
  await stock.repository.reserve(acme.id, { checkoutSnapshotId: 'snapshot-1', items: [{ productId: 'print', quantity: 2 }], expiresAt: new Date(Date.parse(now) + 35 * 60_000).toISOString(), now });
  const changed = await requestPublicOffer(h.app, { ...headers, 'if-none-match': first.headers.get('etag') ?? '' });
  expect(changed.status).toBe(200);
  expect(changed.headers.get('etag')).not.toBe(first.headers.get('etag'));
  expect((await changed.json()).data.salesLinks).toMatchObject([{ slug: link.slug, soldOut: true, available: 0 }]);
});

it('uses current bundle price amounts, currencies and identifiers for coupon previews and simulated orders', async () => {
  const h = simulatedBundleApp();
  h.base.prices.listActiveByProducts = async () => h.products.map((item) => ({ id: `current-${item.id}`, productId: item.id, tenantId: acme.id, amountCents: 4900, currency: 'EUR', kind: 'one_time', interval: null, active: true, createdAt: h.base.clock.nowIso() }));
  const lowestSince = vi.fn(async (_tenantId: string, input: { currentAmountCents: number }) => input.currentAmountCents);
  h.base.priceHistory = { lowestSince };
  const response = await h.app.request(API_PATHS.couponCheckoutValidation, { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', couponCode: 'BUNDLE' }) });
  expect(response.status).toBe(200);
  expect((await response.json()).data.breakdown).toMatchObject({ originalCents: 9800, finalCents: 8820, currency: 'EUR' });
  expect(lowestSince).toHaveBeenCalledWith(acme.id, expect.objectContaining({ productId: 'print', priceId: 'current-print', currentAmountCents: 4900 }));
  expect(lowestSince).toHaveBeenCalledWith(acme.id, expect.objectContaining({ productId: 'digital', priceId: 'current-digital', currentAmountCents: 4900 }));
  const purchased = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', couponCode: 'BUNDLE' });
  expect(purchased.status).toBe(200);
  expect(h.orders[0]).toMatchObject({ amountCents: 8820, currency: 'EUR', lines: [{ productId: 'print', priceId: 'current-print', grossCents: 4900 }, { productId: 'digital', priceId: 'current-digital', grossCents: 4900 }] });
});


describe('a product sold only through sales links over the public routes', () => {
  const bundleApp = (digital: 'sales_links_only' | 'missing') => {
    const h = simulatedBundleApp();
    const index = h.products.findIndex((item) => item.id === 'digital');
    const found = h.products[index];
    if (found === undefined) throw new Error('Missing bundle product');
    if (digital === 'missing') h.products.splice(index, 1);
    else h.products[index] = { ...found, salesChannel: 'sales_links_only' };
    return h;
  };
  const headers = { host: 'acme.localhost', 'content-type': 'application/json' };
  const post = (app: ReturnType<typeof buildApp>, path: string, body: Record<string, unknown>) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });

  it.each([
    ['the public offer by reference', (app: ReturnType<typeof buildApp>) => app.request(`${API_PATHS.publicOffer}?productRef=digital`, { headers })],
    ['a standalone checkout session', (app: ReturnType<typeof buildApp>) => post(app, API_PATHS.checkoutSession, { productId: 'digital', email: 'buyer@example.test', termsAccepted: true })],
    ['a standalone coupon check', (app: ReturnType<typeof buildApp>) => post(app, API_PATHS.couponCheckoutValidation, { productId: 'digital', email: 'buyer@example.test', couponCode: 'BUNDLE' })],
    ['a simulated purchase', (app: ReturnType<typeof buildApp>) => purchase(app, { host: 'acme.localhost' }, { productId: 'digital', email: 'buyer@example.test' })],
  ])('answers %s exactly like an unknown product', async (_entry, send) => {
    const linkOnly = bundleApp('sales_links_only');
    const refused = await send(linkOnly.app);
    const unknown = await send(bundleApp('missing').app);
    expect(refused.status).toBe(unknown.status);
    expect(await refused.text()).toBe(await unknown.text());
    expect(linkOnly.orders).toEqual([]);
  });

  it('leaves it out of the listed catalogue', async () => {
    const response = await requestPublicOffer(bundleApp('sales_links_only').app, headers);
    expect((await response.json()).data.products.map((item: { id: string }) => item.id)).toEqual(['print']);
  });

  it('still sells it through the sales link and keeps its checkout consents in the sales-link read', async () => {
    const h = bundleApp('sales_links_only');
    const consentDefinitions = new InMemoryConsentDefinitionRepository();
    await consentDefinitions.create(acme.id, {
      id: 'definition-news', tenantId: acme.id, key: 'news', kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
      documentRef: { mode: 'url', url: 'https://acme.example/news' }, status: 'active', createdAt: h.base.clock.nowIso(), updatedAt: h.base.clock.nowIso(),
    }, {
      id: 'definition-news-1', tenantId: acme.id, definitionId: 'definition-news', version: 1, label: 'Workshop news',
      documentVersionRef: { mode: 'url', url: 'https://acme.example/news-v1' }, createdAt: h.base.clock.nowIso(), createdBy: null,
    });
    const index = h.products.findIndex((item) => item.id === 'digital');
    const digital = h.products[index];
    if (digital === undefined) throw new Error('Missing bundle product');
    h.products[index] = { ...digital, checkoutConsentDefinitionIds: ['definition-news'] };
    h.base.marketing = { ...marketingDeps(), definitions: consentDefinitions };
    h.base.salesLinkManagement = { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
    const app = buildApp(h.base);
    const read = await app.request('/api/public/sales-links/bundle', { headers });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ ok: true, data: {
      lines: [{ productId: 'print' }, { productId: 'digital' }],
      marketingConsents: [{ definitionId: 'definition-news', label: 'Workshop news' }],
    } });
    const standalone = await app.request(`${API_PATHS.publicOffer}?productRef=digital`, { headers });
    expect((await standalone.json()).data.products).toEqual([]);
    const purchased = await purchase(app, { host: 'acme.localhost' }, { productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test' });
    expect(purchased.status).toBe(200);
    expect(h.orders).toMatchObject([{ salesLinkId: 'bundle-link', lines: [{ productId: 'print' }, { productId: 'digital' }] }]);
    expect(h.grants.map((grant) => grant.productId)).toEqual(['digital']);
  });
});

describe('cart checkout over the public checkout routes', () => {
  const poster = '00000000-0000-4000-8000-0000000000a1';
  const mug = '00000000-0000-4000-8000-0000000000a2';
  const ebook = '00000000-0000-4000-8000-0000000000a3';
  const frame = '00000000-0000-4000-8000-0000000000a5';
  const foreignLamp = '00000000-0000-4000-8000-0000000000b1';
  const unknownProduct = '00000000-0000-4000-8000-0000000000c1';
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };
  const cartApp = (options: { surfaces?: SurfaceScenario; perUnitAmount?: number; couponPercent?: number; deliveryCents?: number; freeFromCents?: number; returnOrigins?: string[]; linkOnlyProductId?: string; missingProductId?: string; legalUrls?: boolean } = {}) => {
    const catalogue: Product[] = [
      { ...product({ id: poster, tenantId: acme.id, title: 'Poster', published: true }), type: 'physical', vatRate: 8 },
      { ...product({ id: mug, tenantId: acme.id, title: 'Mug', published: true }), type: 'physical', vatRate: 23 },
      { ...product({ id: ebook, tenantId: acme.id, title: 'Ebook', published: true }), type: 'digital_download', vatRate: 5 },
      { ...product({ id: frame, tenantId: acme.id, title: 'Frame', published: true }), type: 'physical', deliveryMethod: 'shipping', vatRate: 23 },
      { ...product({ id: foreignLamp, tenantId: globex.id, title: 'Globex Secret Lamp', published: true }), type: 'physical', vatRate: 23, priceCents: 7777, currency: 'EUR' },
    ];
    const products: Product[] = catalogue.filter((item) => item.id !== options.missingProductId)
      .map((item) => item.id === options.linkOnlyProductId ? { ...item, salesChannel: 'sales_links_only' } : item);
    const base = deps({ products, ...(options.surfaces === undefined ? {} : { surfaces: options.surfaces }) });
    const now = base.clock.nowIso();
    const amounts: Record<string, number> = { [poster]: 3500, [mug]: 2500, [ebook]: 1500, [frame]: 4000, [foreignLamp]: 7777 };
    base.prices.listActiveByProducts = async (tenantId, productIds) => products
      .filter((item) => item.tenantId === tenantId && productIds.includes(item.id))
      .map((item): ProductPrice => ({ id: `price-${item.title.toLowerCase()}`, productId: item.id, tenantId: item.tenantId, amountCents: amounts[item.id] ?? 0, currency: item.currency, kind: 'one_time', interval: null, active: true, createdAt: now }));
    const settings = base.tenants.findSettings;
    base.tenants.findSettings = async (tenantId) => {
      const found = await settings(tenantId);
      const stored = found === null || options.legalUrls !== true ? found : { ...found, termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy' };
      const withOrigins = stored === null || options.returnOrigins === undefined ? stored : { ...stored, checkoutReturnOrigins: options.returnOrigins };
      return withOrigins === null || options.deliveryCents === undefined ? withOrigins : { ...withOrigins, shippingRates: [
        { id: 'courier', label: 'Courier', amountCents: options.deliveryCents, freeFromCents: options.freeFromCents, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true },
      ] };
    };
    const snapshots = new Map<string, CheckoutSnapshot>();
    base.checkoutSnapshots = {
      markProviderPending: async () => undefined,
      findByProviderSession: async () => null,
      create: async (_, snapshot) => { snapshots.set(snapshot.id, snapshot); },
      attachProviderSession: async () => undefined,
      findById: async (_, id) => snapshots.get(id) ?? null,
    };
    const stock = createStockRepositoryFake();
    stock.track(acme.id, poster, 5);
    stock.track(acme.id, frame, 3);
    stock.track(globex.id, foreignLamp, 4321);
    base.stock = stock.repository;
    const orders = installCheckoutOrderStore(base);
    const coupon = couponSchema.parse({ id: 'coupon', tenantId: acme.id, code: 'CART', ...(options.perUnitAmount === undefined ? { kind: 'percent', value: options.couponPercent ?? 10, scope: { kind: 'all' } } : { kind: 'amount', value: options.perUnitAmount, currency: 'PLN', scope: { kind: 'products', productIds: [mug], mode: 'per_unit' } }), appliesTo: 'one_time', recurringDuration: 'first_invoice', startsAt: null, endsAt: null, maxRedemptions: null, maxRedemptionsPerMember: null, status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: now });
    base.coupons = { findByCode: async () => coupon, findById: async () => coupon, cacheStripeIds: async () => coupon, create: async () => coupon, archive: async () => coupon };
    base.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async (_, input) => { orders.push(input.order); return true; } };
    const couponSessions = new Map<string, CouponCheckoutSession>();
    base.couponCheckoutSessions = { create: async (_, session) => { couponSessions.set(session.id, session); }, attachProviderSession: async () => undefined, findById: async (_, id) => couponSessions.get(id) ?? null };
    base.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
    base.tenantSecrets = { ...base.tenantSecrets, findByKey: async (tenantId, key) => ({ id: `secret-${key}`, tenantId, key, ciphertext: 'ciphertext', iv: 'iv', authTag: 'auth-tag', maskedPreview: '••••text', updatedAt: now }) };
    const createCheckoutSession = vi.fn(base.payment.createCheckoutSession);
    base.payment = { ...base.payment, createCheckoutSession, ensureCouponPromotion: async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promo-cart' }) };
    const requestHeaders = options.surfaces === undefined ? headers : { ...headers, host: surfaceHostIn(options.surfaces, 'checkout') };
    const post = (path: string, body: Record<string, unknown>) => buildApp(base).request(path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) });
    return { post, createCheckoutSession, snapshots, stock, orders, base, couponSessions };
  };
  const cartLines = [{ productId: poster, quantity: 2 }, { productId: mug, quantity: 1 }];
  const sessionBody = { lines: cartLines, email: 'buyer@example.test', termsAccepted: true, couponCode: 'CART' };
  const couponBody = { lines: cartLines, email: 'buyer@example.test', couponCode: 'CART' };

  it.each(['none', 'unknown', 'unlisted', 'archived', 'email-required', 'accepted'])('checks the cart delivery gate before creating any checkout: %s', async (scenario) => {
    const h = cartApp({ deliveryCents: 500 });
    const current = await h.base.tenants.findSettings(acme.id);
    const original = await h.base.coupons?.findByCode(acme.id, 'CART');
    if (current === null || original == null || h.base.coupons === undefined) throw new Error('Expected checkout settings');
    h.base.tenants.findSettings = async () => ({ ...current, shippingRates: (current.shippingRates ?? []).map((rate) => ({ ...rate, unlockedByCouponIds: [scenario === 'unlisted' ? 'other-coupon' : original.id] })) });
    h.base.coupons.findByCode = async () => scenario === 'unknown' ? null : { ...original,
      ...(scenario === 'archived' ? { status: 'archived' as const } : {}), ...(scenario === 'email-required' ? { maxRedemptionsPerMember: 1 } : {}),
    };
    const response = await h.post(API_PATHS.checkoutSession, { lines: [{ productId: frame, quantity: 1 }], shipping: { rateId: 'courier' }, termsAccepted: true,
      ...(scenario === 'none' ? {} : { couponCode: 'CART' }), ...(scenario === 'email-required' ? {} : { email: 'buyer@example.test' }),
    });
    expect(response.status).toBe(scenario === 'accepted' ? 200 : 400);
    if (scenario === 'accepted') {
      expect([...h.couponSessions.values()]).toMatchObject([{ couponId: original.id }]);
      expect([...h.snapshots.values()]).toMatchObject([{ shipping: { rateId: 'courier' } }]);
      expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({ promotionCodeId: 'promo-cart', shipping: { option: { amountCents: 500 } } });
    } else {
      expect(await response.json()).toMatchObject({ ok: false, error: { message: 'The selected delivery option is not available' } });
      expect(h.createCheckoutSession).not.toHaveBeenCalled();
      expect(h.snapshots.size).toBe(0);
    }
  });

  it('keeps the terms on the cart page when the workspace has legal URLs', async () => {
    const h = cartApp({ legalUrls: true });
    const refused = await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Accepting the terms and privacy policy is required' } });
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
    expect((await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test', termsAccepted: true })).status).toBe(200);
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).not.toHaveProperty('stripeTerms');
  });

  it('starts one payment for the cart lines at their quantities and holds stock per line quantity', async () => {
    const h = cartApp();
    const response = await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test', termsAccepted: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { url: 'https://checkout.local/cs', free: false } });
    expect(h.createCheckoutSession).toHaveBeenCalledOnce();
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
      productId: poster, priceCents: 9500, currency: 'PLN', customerEmail: 'buyer@example.test',
      lines: [{ productId: poster, quantity: 2, grossCents: 7000 }, { productId: mug, quantity: 1, grossCents: 2500 }],
    });
    expect([...h.snapshots.values()].map((snapshot) => snapshot.lines.map((line) => [line.productId, line.quantity]))).toEqual([[[poster, 2], [mug, 1]]]);
    expect(h.stock.reservations.map((row) => [row.productId, row.quantity])).toEqual([[poster, 2]]);
  });

  it.each([
    ['a product ID', { productId: poster }],
    ['a price ID', { priceId: 'price-poster' }],
    ['a sales-link slug', { salesLinkSlug: 'bundle' }],
    ['a sales-link ID', { salesLinkId: 'bundle-link' }],
    ['variant selections', { variantSelections: [] }],
    ['an unknown field', { amountCents: 1 }],
  ])('rejects lines together with %s on both routes', async (_case, extra) => {
    const h = cartApp();
    const unrecognized = { ok: false, error: { code: 'validation', details: { formErrors: [expect.stringContaining(`'${Object.keys(extra)[0] ?? ''}'`)] } } };
    const session = await h.post(API_PATHS.checkoutSession, { ...sessionBody, ...extra });
    expect(session.status).toBe(400);
    expect(await session.json()).toMatchObject(unrecognized);
    const coupon = await h.post(API_PATHS.couponCheckoutValidation, { ...couponBody, ...extra });
    expect(coupon.status).toBe(400);
    expect(await coupon.json()).toMatchObject(unrecognized);
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('accepts the bare cart form on both routes', async () => {
    const h = cartApp();
    expect((await h.post(API_PATHS.checkoutSession, sessionBody)).status).toBe(200);
    expect(h.createCheckoutSession).toHaveBeenCalledOnce();
    expect((await h.post(API_PATHS.couponCheckoutValidation, couponBody)).status).toBe(200);
  });

  it('rejects the session-only terms consent field on the cart coupon route', async () => {
    const response = await cartApp().post(API_PATHS.couponCheckoutValidation, { ...couponBody, termsAccepted: true });
    expect(response.status).toBe(400);
  });

  it('rejects a price sent inside a cart line', async () => {
    const h = cartApp();
    const response = await h.post(API_PATHS.checkoutSession, { lines: [{ productId: poster, quantity: 1, grossCents: 1 }], termsAccepted: true });
    expect(response.status).toBe(400);
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('previews and starts a cart coupon against the requested EUR prices', async () => {
    const h = cartApp();
    const prices = h.base.prices.listActiveByProducts;
    h.base.prices.listActiveByProducts = async (tenantId, productIds) => (await prices(tenantId, productIds)).flatMap((price) => [
      price, { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 500 },
    ]);
    const preview = await h.post(API_PATHS.couponCheckoutValidation, { ...couponBody, currency: 'EUR' });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ data: { breakdown: { originalCents: 1500, finalCents: 1350, currency: 'EUR' } } });
    expect((await h.post(API_PATHS.checkoutSession, { ...sessionBody, currency: 'EUR' })).status).toBe(200);
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({ priceCents: 1500, currency: 'EUR',
      successUrl: expect.stringContaining('&currency=EUR'), cancelUrl: expect.stringContaining('&currency=EUR') });
    expect([...h.couponSessions.values()]).toMatchObject([{ originalCents: 1500, finalCents: 1350, currency: 'EUR' }]);
  });

  it('refuses a PLN amount cart coupon for the requested EUR prices and keeps PLN without a currency', async () => {
    const h = cartApp({ perUnitAmount: 1000 });
    const prices = h.base.prices.listActiveByProducts;
    h.base.prices.listActiveByProducts = async (tenantId, productIds) => (await prices(tenantId, productIds)).flatMap((price) => [
      price, { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 500 },
    ]);
    const mismatch = await h.post(API_PATHS.couponCheckoutValidation, { ...couponBody, currency: 'EUR' });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    const fallback = await h.post(API_PATHS.couponCheckoutValidation, couponBody);
    expect(fallback.status).toBe(200);
    expect(await fallback.json()).toMatchObject({ data: { breakdown: { originalCents: 9500, discountCents: 1000, finalCents: 8500, currency: 'PLN' } } });
  });

  it('returns the coupon discount for the cart subtotal', async () => {
    const h = cartApp();
    const response = await h.post(API_PATHS.couponCheckoutValidation, { lines: cartLines, email: 'buyer@example.test', couponCode: 'CART' });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      breakdown: { couponId: 'coupon', code: 'CART', originalCents: 9500, discountCents: 950, finalCents: 8550, lowestPriceLast30DaysCents: 9500, currency: 'PLN' },
      recurringDuration: 'first_invoice',
    });
  });

  it.each([1000, 4000])('previews the actual eligible unit discount in a mixed cart (value %i)', async (perUnitAmount) => {
    const h = cartApp({ perUnitAmount });
    const response = await h.post(API_PATHS.couponCheckoutValidation, { lines: [{ productId: poster, quantity: 1 }, { productId: mug, quantity: 3 }], couponCode: 'CART' });
    const discountCents = Math.min(perUnitAmount, 2500) * 3;
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      breakdown: { couponId: 'coupon', code: 'CART', originalCents: 11000, discountCents, finalCents: 11000 - discountCents, lowestPriceLast30DaysCents: 11000, currency: 'PLN' },
      recurringDuration: 'first_invoice',
    });
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns the buyer to the hosted cart page with its lines after a cancelled payment', async () => {
    const h = cartApp();
    const response = await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test', termsAccepted: true });
    expect(response.status).toBe(200);
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
      successUrl: 'http://acme.localhost:48730/checkout/cart/pay?status=success&purchase_kind=one_time&session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: `http://acme.localhost:48730/checkout/cart/pay?status=cancelled&lines=${poster}.2~${mug}.1`,
    });
  });

  it.each(SURFACE_SCENARIOS)('returns the cart buyer to the checkout surface with $name', async (scenario) => {
    const h = cartApp({ surfaces: scenario });
    const response = await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test', termsAccepted: true });
    expect(response.status).toBe(200);
    const checkout = surfaceOriginIn(scenario, 'checkout');
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
      successUrl: `${checkout}/checkout/cart/pay?status=success&purchase_kind=one_time&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${checkout}/checkout/cart/pay?status=cancelled&lines=${poster}.2~${mug}.1`,
    });
  });

  it('stores the client reference of a cart on its snapshot without sending it to Stripe', async () => {
    const h = cartApp();
    const clientReference = `shop-${'c'.repeat(195)}`;
    const response = await h.post(API_PATHS.checkoutSession, { lines: cartLines, email: 'buyer@example.test', termsAccepted: true, clientReference });
    expect(response.status).toBe(200);
    expect([...h.snapshots.values()].map((snapshot) => snapshot.clientReference)).toEqual([clientReference]);
    expect(h.createCheckoutSession).toHaveBeenCalledOnce();
    expect(JSON.stringify(h.createCheckoutSession.mock.calls[0]?.[0])).not.toContain('shop-');
  });

  it('copies the client reference of a cart that a full coupon makes free onto its paid order', async () => {
    const h = cartApp({ couponPercent: 100 });
    const response = await h.post(API_PATHS.checkoutSession, { lines: [{ productId: ebook, quantity: 1 }], email: 'buyer@example.test', termsAccepted: true, couponCode: 'CART', clientReference: 'shop-cart-8812' });
    expect(response.status).toBe(200);
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ status: 'paid', clientReference: 'shop-cart-8812' });
  });

  it.each([
    ['201 characters', 'r'.repeat(201)],
    ['only spaces', '   '],
    ['a line break', 'cart\n8812'],
    ['a non-ASCII character', 'cart-\u00e9'],
  ])('refuses a client reference of %s on both request forms', async (_case, clientReference) => {
    const h = cartApp();
    for (const body of [{ ...sessionBody, clientReference }, { productId: poster, email: 'buyer@example.test', termsAccepted: true, clientReference }]) {
      const response = await h.post(API_PATHS.checkoutSession, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', details: { fieldErrors: { clientReference: expect.arrayContaining([expect.any(String)]) } } } });
    }
    expect(h.snapshots.size).toBe(0);
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('sends an allowed cancel address as the Stripe cancel URL and keeps the success URL on both request forms', async () => {
    for (const form of [{ lines: cartLines }, { productId: poster }]) {
      const plain = cartApp({ returnOrigins: ['https://shop.example.test'] });
      expect((await plain.post(API_PATHS.checkoutSession, { ...form, email: 'buyer@example.test', termsAccepted: true })).status).toBe(200);
      const h = cartApp({ returnOrigins: ['https://shop.example.test'] });
      const response = await h.post(API_PATHS.checkoutSession, {
        ...form, email: 'buyer@example.test', termsAccepted: true,
        returnUrl: 'https://shop.example.test/thanks#done', cancelUrl: 'https://shop.example.test/cart?step=2#lines',
      });
      expect(response.status).toBe(200);
      expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
        cancelUrl: 'https://shop.example.test/cart?step=2', successUrl: plain.createCheckoutSession.mock.calls[0]?.[0].successUrl,
      });
      expect([...h.snapshots.values()].map((snapshot) => snapshot.returnUrl)).toEqual(['https://shop.example.test/thanks']);
    }
  });

  it.each([
    ['the http scheme', 'http://shop.example.test/cart'],
    ['a foreign origin', 'https://elsewhere.example.test/cart'],
    ['the same host on another port', 'https://shop.example.test:8443/cart'],
    ['a credentials part', 'https://buyer:secret@shop.example.test/cart'],
    ['2001 characters', `https://shop.example.test/${'a'.repeat(2001 - 'https://shop.example.test/'.length)}`],
    ['a javascript: URL', 'javascript:alert(document.cookie)'],
    ['a data: URL', 'data:text/html,<script>alert(1)</script>'],
  ])('answers 400 without echoing a return or cancel address with %s', async (_case, url) => {
    const h = cartApp({ returnOrigins: ['https://shop.example.test'] });
    for (const field of ['returnUrl', 'cancelUrl']) {
      for (const form of [{ lines: cartLines }, { productId: poster }]) {
        const response = await h.post(API_PATHS.checkoutSession, { ...form, email: 'buyer@example.test', termsAccepted: true, [field]: url });
        expect(response.status).toBe(400);
        const body = await response.text();
        expect(JSON.parse(body)).toMatchObject({ ok: false, error: { code: 'validation' } });
        expect(body).not.toContain(url);
        expect(body).not.toContain(JSON.stringify(url).slice(1, -1));
      }
    }
    expect(h.snapshots.size).toBe(0);
    expect(h.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('sends free cart delivery to the payment adapter even when the coupon drops the total below the threshold', async () => {
    const h = cartApp({ deliveryCents: 1500, freeFromCents: 9500 });
    const response = await h.post(API_PATHS.checkoutSession, {
      ...sessionBody, lines: [{ productId: frame, quantity: 2 }, { productId: ebook, quantity: 1 }], shipping: { rateId: 'courier' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { coupon: { originalCents: 9500, finalCents: 8550 } } });
    expect(h.createCheckoutSession).toHaveBeenCalledOnce();
    expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
      priceCents: 9500, promotionCodeId: 'promo-cart', shipping: { option: { amountCents: 0, currency: 'PLN' } },
    });
    const [snapshot] = h.snapshots.values();
    expect(snapshot?.shipping?.amountCents).toBe(0);
    expect(snapshot?.lines.at(-1)).toMatchObject({ productType: 'shipping', grossCents: 0, netCents: 0, vatCents: 0 });
  });

  describe('a cart that a full coupon makes free', () => {
    const freeBody = { email: 'buyer@example.test', termsAccepted: true, couponCode: 'CART' };

    it('completes without Stripe as a paid order with the line quantities and commits the stock per line quantity', async () => {
      const h = cartApp({ couponPercent: 100 });
      const response = await h.post(API_PATHS.checkoutSession, { ...freeBody, lines: [{ productId: poster, quantity: 2 }, { productId: ebook, quantity: 1 }] });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, data: {
        free: true,
        url: expect.stringContaining('http://acme.localhost:48730/checkout/cart/pay?status=success&purchase_kind=one_time&session_id=free_'),
        coupon: { originalCents: 8500, discountCents: 8500, finalCents: 0 },
      } });
      expect(h.createCheckoutSession).not.toHaveBeenCalled();
      expect(h.orders).toHaveLength(1);
      expect(h.orders[0]).toMatchObject({
        productId: poster, status: 'paid', provider: 'simulated', amountCents: 0, discountCents: 8500, currency: 'PLN',
        lines: [
          { productId: poster, productType: 'physical', quantity: 2, grossCents: 7000, issuedCount: 0 },
          { productId: ebook, productType: 'digital_download', quantity: 1, grossCents: 1500 },
        ],
      });
      expect(h.orders[0]?.shipping ?? null).toBeNull();
      expect(h.stock.events.map((event) => [event.productId, event.type, event.quantity])).toEqual([[poster, 'reserved', 2], [poster, 'committed', -2]]);
      expect(h.stock.reservations.map((row) => [row.productId, row.quantity, row.status])).toEqual([[poster, 2, 'committed']]);
      expect(h.stock.levels.get(acme.id, poster)).toMatchObject({ onHand: 3, reserved: 0 });
    });

    it.each([undefined, 9500])('charges the base delivery fee through Stripe for a fully discounted cart (threshold %s)', async (freeFromCents) => {
      const h = cartApp({ couponPercent: 100, deliveryCents: 1500, ...(freeFromCents === undefined ? {} : { freeFromCents }) });
      const response = await h.post(API_PATHS.checkoutSession, { ...freeBody, lines: [{ productId: frame, quantity: 2 }, { productId: ebook, quantity: 1 }], shipping: { rateId: 'courier' } });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, data: {
        free: false, url: 'https://checkout.local/cs', coupon: { originalCents: 9500, discountCents: 9500, finalCents: 0 },
      } });
      expect(h.createCheckoutSession).toHaveBeenCalledOnce();
      expect(h.createCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
        priceCents: 9500, promotionCodeId: 'promo-cart',
        lines: [{ productId: frame, quantity: 2, grossCents: 8000 }, { productId: ebook, quantity: 1, grossCents: 1500 }],
        shipping: { allowedCountries: ['PL'], option: { label: 'Courier', amountCents: 1500, currency: 'PLN' } },
      });
      const [snapshot] = h.snapshots.values();
      expect(snapshot?.shipping).toMatchObject({ rateId: 'courier', amountCents: 1500 });
      expect(snapshot?.shipping).not.toHaveProperty('baseAmountCents');
      expect(snapshot?.lines.map((line) => [line.productId, line.quantity, line.grossCents])).toEqual([
        [frame, 2, 8000], [ebook, 1, 1500], ['shipping:courier', undefined, 1500],
      ]);
      expect(h.orders).toHaveLength(0);
      expect(h.stock.levels.get(acme.id, frame)).toMatchObject({ onHand: 3, reserved: 2 });
    });

    it('refuses a shipped cart with a zero base delivery fee before any snapshot, hold or order', async () => {
      const h = cartApp({ couponPercent: 100, deliveryCents: 0 });
      const response = await h.post(API_PATHS.checkoutSession, { ...freeBody, lines: [{ productId: frame, quantity: 2 }, { productId: ebook, quantity: 1 }], shipping: { rateId: 'courier' } });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: 'Delivery is not available for free orders' } });
      expect(h.createCheckoutSession).not.toHaveBeenCalled();
      expect(h.snapshots.size).toBe(0);
      expect(h.orders).toHaveLength(0);
      expect(h.stock.events).toEqual([]);
    });
  });

  it.each([
    ['session', API_PATHS.checkoutSession, { email: 'buyer@example.test', termsAccepted: true }],
    ['coupon', API_PATHS.couponCheckoutValidation, { email: 'buyer@example.test', couponCode: 'CART' }],
  ])('refuses a product of another workspace on the %s route like an unknown product, without revealing it', async (_route, path, body) => {
    const notFoundBody = (productId: string) => ({ ok: false, error: { code: 'not_found', message: `No published product "${productId}" in this tenant` } });
    for (const lines of [[{ productId: foreignLamp, quantity: 1 }], [{ productId: poster, quantity: 1 }, { productId: foreignLamp, quantity: 1 }]]) {
      const h = cartApp();
      const response = await h.post(path, { ...body, lines });
      expect(response.status).toBe(404);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(notFoundBody(foreignLamp));
      for (const secret of ['Globex Secret Lamp', '7777', '77.77', 'EUR', '4321', 'price-globex']) expect(text).not.toContain(secret);
      expect(h.createCheckoutSession).not.toHaveBeenCalled();
      expect(h.snapshots.size).toBe(0);
      expect(h.stock.events).toEqual([]);
    }
    const unknown = await cartApp().post(path, { ...body, lines: [{ productId: unknownProduct, quantity: 1 }] });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual(notFoundBody(unknownProduct));
  });

  it.each([
    ['session', API_PATHS.checkoutSession, { email: 'buyer@example.test', termsAccepted: true }],
    ['coupon', API_PATHS.couponCheckoutValidation, { email: 'buyer@example.test', couponCode: 'CART' }],
  ])('refuses a whole cart holding a product sold only through sales links on the %s route exactly like an unknown product', async (_route, path, body) => {
    for (const lines of [[{ productId: ebook, quantity: 1 }], [{ productId: poster, quantity: 1 }, { productId: ebook, quantity: 1 }]]) {
      const h = cartApp({ linkOnlyProductId: ebook });
      const refused = await h.post(path, { ...body, lines });
      const unknown = await cartApp({ missingProductId: ebook }).post(path, { ...body, lines });
      expect(refused.status).toBe(404);
      expect(refused.status).toBe(unknown.status);
      expect(await refused.text()).toBe(await unknown.text());
      expect(h.createCheckoutSession).not.toHaveBeenCalled();
      expect(h.snapshots.size).toBe(0);
      expect(h.stock.events).toEqual([]);
    }
  });
});

describe('public order QR response', () => {
  const token = 'b'.repeat(64);
  const storedOrder = orderListItemSchema.parse({ id: 'order-number', tenantId: acme.id, memberId: 'member', productId: 'physical', priceId: null, kind: 'one_time', status: 'paid', amountCents: 10500, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0, createdAt: '2026-10-08T12:00:00.000Z', memberEmail: 'buyer@example.org', memberName: 'Buyer', productTitle: 'Printed material', couponCode: null, verificationToken: token });
  const qrApp = () => {
    const base = deps();
    base.orderVerification = {
      findByToken: async (tenantId, reference) => tenantId === storedOrder.tenantId && reference === token ? storedOrder : null,
      findByReference: async () => { throw new Error('Public images must not accept order numbers'); },
      issueLine: async () => { throw new Error('Public images must not issue items'); },
    };
    base.renderQrPng = async () => new Uint8Array([137, 80, 78, 71]);
    return buildApp(base);
  };
  it('serves only PNG bytes without authentication or shared caching', async () => {
    const response = await qrApp().request(`/api/public/orders/qr/${token}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([137, 80, 78, 71]);
  });
  it('returns not found for an order number or another workspace', async () => {
    const app = qrApp();
    expect((await app.request('/api/public/orders/qr/order-number', { headers: { host: 'acme.localhost' } })).status).toBe(404);
    expect((await app.request(`/api/public/orders/qr/${token}`, { headers: { host: 'globex.localhost' } })).status).toBe(404);
  });
});

describe('Stripe permission probe route', () => {
  it('allows the owner, rejects other principals and validates mode', async () => {
    const probe = vi.fn(async () => ok([
      { resource: 'Subscriptions' as const, permission: 'read' as const, status: 'ok' as const },
    ]));
    const payment = { ...deps().payment, probeStripePermissions: probe };
    const request = { method: 'POST', headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' }, body: JSON.stringify({ mode: 'test' }) };
    const response = await scopedApp('owner', { overrides: { payment } }).request(API_PATHS.stripeProbePermissions, request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { mode: 'test', allOk: true } });
    expect(probe).toHaveBeenCalledOnce();
    for (const scope of ['member', 'staff'] as const) {
      expect((await scopedApp(scope, { overrides: { payment } }).request(API_PATHS.stripeProbePermissions, request)).status).toBe(403);
    }
    expect((await scopedApp('owner', { overrides: { payment } }).request(API_PATHS.stripeProbePermissions, {
      ...request, body: JSON.stringify({ mode: 'unknown' }),
    })).status).toBe(400);
    expect(probe).toHaveBeenCalledOnce();
  });
});


describe('catalog cleanup authorization', () => {
  const headers = { [TENANT_HEADER]: acme.slug, 'content-type': 'application/json' };
  const course: Course = {
    id: 'catalog-course', tenantId: acme.id, name: 'Catalog course', description: '',
    imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: true,
    legacyId: null, createdAt: '2026-10-01T00:00:00.000Z', archivedAt: null,
  };

  it.each(['archive', 'restore'] as const)('allows staff and refuses members for course %s', async (action) => {
    const base = deps();
    const setArchived = vi.fn<AppDeps['courses']['setArchived']>(async (_tenantId, _id, archivedAt) => ({ kind: 'saved', course: { ...course, archivedAt } }));
    const courses: AppDeps['courses'] = { ...base.courses, findById: async () => action === 'archive' ? course : { ...course, archivedAt: '2026-10-02T00:00:00.000Z' }, setArchived };
    const overrides: Partial<AppDeps> = {
      courses,
      courseWrites: serialCourseWriteFakeWithoutRollback({ courses, modules: base.modules, lessons: base.lessons }),
      products: { ...base.products, listByTenant: async () => [] },
    };
    const path = action === 'archive' ? API_PATHS.coursesArchive : API_PATHS.coursesRestore;
    const request = { method: 'POST', headers, body: JSON.stringify({ courseId: course.id }) };
    expect((await scopedApp('member', { overrides }).request(path, request)).status).toBe(403);
    expect(setArchived).not.toHaveBeenCalled();
    expect((await scopedApp('staff', { overrides }).request(path, request)).status).toBe(200);
    expect(setArchived).toHaveBeenCalledTimes(1);
  });

  it('allows staff to delete drafts and refuses members before persistence', async () => {
    const deleteDraft = vi.fn<AppDeps['productDrafts']['deleteDraft']>(async () => ({ kind: 'deleted', assets: [] }));
    const overrides = { productDrafts: { deleteDraft } };
    const request = { method: 'POST', headers, body: JSON.stringify({ productId: 'draft-1' }) };
    expect((await scopedApp('member', { overrides }).request(API_PATHS.productsDelete, request)).status).toBe(403);
    expect(deleteDraft).not.toHaveBeenCalled();
    expect((await scopedApp('staff', { overrides }).request(API_PATHS.productsDelete, request)).status).toBe(200);
    expect(deleteDraft).toHaveBeenCalledExactlyOnceWith(acme.id, 'draft-1');
  });

  it('selects archived courses and rejects invalid filter input', async () => {
    const base = deps();
    const archived = { ...course, id: 'archived-course', archivedAt: '2026-10-02T00:00:00.000Z' };
    const app = scopedApp('staff', { overrides: { courses: { ...base.courses, list: async () => [course, archived] } } });
    const activeResponse = await app.request(API_PATHS.courses, { headers });
    expect(await activeResponse.json()).toMatchObject({ ok: true, data: { courses: [{ id: course.id }] } });
    const archivedResponse = await app.request(`${API_PATHS.courses}?archived=true`, { headers });
    expect(await archivedResponse.json()).toMatchObject({ ok: true, data: { courses: [{ id: archived.id }] } });
    expect((await app.request(`${API_PATHS.courses}?archived=invalid`, { headers })).status).toBe(400);
  });
});

const directSalesLinkApp = async (cancelReturnUrl?: string, surfaces?: SurfaceScenario) => {
  const h = simulatedBundleApp('all', 10, surfaces);
  if (cancelReturnUrl !== undefined) h.link.cancelReturnUrl = cancelReturnUrl;
  const settings = await h.base.tenants.findSettings(acme.id);
  if (settings === null) throw new Error('Missing test settings');
  h.base.tenants.findSettings = async () => ({ ...settings, termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy', faviconUrl: 'https://acme.example/icon.png' });
  h.base.salesLinkManagement = { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
  const create = vi.fn(h.base.payment.createCheckoutSession);
  h.base.payment.createCheckoutSession = create;
  h.base.tenantSecrets.findByKey = async (tenantId, key) => key.startsWith('stripe.test') ? null : ({ id: `secret-${key}`, tenantId, key, ciphertext: 'cipher', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() });
  const coupons = h.base.coupons;
  if (coupons === undefined) throw new Error('Missing test coupons');
  return { ...h, create, settings, coupons };
};

describe('stock-tracked sales links', () => {
  it('renders the unavailable handoff for a sold-out link and refuses its checkout with sold_out', async () => {
    const h = await directSalesLinkApp();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'print', 0);
    h.base.stock = stock.repository;
    h.base.salesLinkManagement = { ...h.base.salesLinkManagement ?? { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids }, stock: stock.repository };
    const page = await h.app.request('/offer/bundle', { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(409);
    const html = await page.text();
    expect(html).toContain(`<p role="status">${directSalesLinkCopyEn.soldOut}</p>`);
    expect(html).not.toContain('<form');
    const checkout = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(checkout.status).toBe(409);
    expect(await checkout.json()).toMatchObject({ ok: false, error: { code: 'sold_out', message: '"Printed item" is sold out' } });
    expect(h.create).not.toHaveBeenCalled();
  });

  it('reserves the last piece for the direct checkout with a 31-minute session and releases it when Stripe fails', async () => {
    const h = await directSalesLinkApp();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'print', 1);
    h.base.stock = stock.repository;
    const checkout = () => h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    expect((await checkout()).status).toBe(200);
    const expiresAt = h.create.mock.calls[0]?.[0].expiresAt;
    expect(Date.parse(expiresAt ?? '') - Date.parse(h.base.clock.nowIso())).toBe(31 * 60_000);
    expect(stock.levels.get(acme.id, 'print')).toMatchObject({ onHand: 1, reserved: 1 });
    expect((await checkout()).status).toBe(409);
    stock.track(acme.id, 'print', 1);
    h.create.mockResolvedValueOnce(err(integrationUnavailable('Stripe is down')));
    expect((await checkout()).status).toBe(503);
    expect(stock.levels.get(acme.id, 'print')).toMatchObject({ onHand: 1, reserved: 0 });
    const failedSnapshotId = h.create.mock.lastCall?.[0].checkoutSnapshotId;
    if (failedSnapshotId === undefined) throw new Error('Missing failed checkout snapshot reference');
    expect(h.snapshots.get(failedSnapshotId)).toMatchObject({ mode: 'live', salesLinkId: h.link.id });
    expect(h.snapshots.get(failedSnapshotId)?.providerSessionId).toBeUndefined();
  });

  it('decrements stock on a simulated purchase and returns sold_out for the next buyer', async () => {
    const h = simulatedBundleApp();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, 'print', 1);
    h.base.stock = stock.repository;
    const first = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'first@example.test' });
    expect(first.status).toBe(200);
    expect(stock.levels.get(acme.id, 'print')).toMatchObject({ onHand: 0, reserved: 0 });
    expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'committed']);
    const second = await purchase(h.app, { host: 'acme.localhost' }, { productId: 'print', salesLinkId: 'bundle-link', email: 'second@example.test' });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, error: { code: 'sold_out' } });
    expect(h.orders).toHaveLength(1);
  });
});

describe('direct public sales-link checkout', () => {
  it.each(['currency=eur', 'currency=GBP', 'currency=', 'currency=EUR&currency=PLN', 'currency=PLN&currency=PLN'])('refuses invalid or repeated currency parameters: %s', async (query) => {
    const h = await directSalesLinkApp();
    const headers = { host: 'acme.localhost' };
    const page = await h.app.request(`/offer/bundle?${query}`, { headers });
    expect(page.status).toBe(400);
    const html = await page.text();
    expect(html).toContain('Choose exactly one supported currency: PLN, EUR or USD.');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('return start(false)');
    const api = await h.app.request(`/api/public/sales-links/bundle?${query}`, { headers });
    expect(api.status).toBe(400);
    const form = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: query,
    });
    expect(form.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('keeps provider credentials out of the checkout error and server logs', async () => {
    const h = await directSalesLinkApp();
    const markers = ['sk_live_FixtureAlpha', 'rk_live_FixtureBeta', 'sk_test_FixtureGamma'];
    const respond = vi.fn(async () => Response.json({ error: {
      type: 'invalid_request_error', message: `Keys ${markers.join(' ')} were rejected`,
    } }, { status: 400 }));
    h.base.payment = createRecordedStripeProvider(withWorkspaceOnlyResolver({
      resolver: { resolve: async () => ok('rk_live_unused') },
    }), respond);
    const logger = { error: vi.fn(), warn: vi.fn() };
    h.base.logger = logger;
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}',
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: {
      code: 'integration_unavailable', message: 'The payment could not be started; try again later',
      details: { paymentRefusal: 'checkout_payment_unavailable' },
    } });
    expect(respond).toHaveBeenCalledOnce();
    const logged = JSON.stringify([logger.error.mock.calls, logger.warn.mock.calls]);
    for (const marker of markers) expect(logged).not.toContain(marker);
  });

  it.each(['coupon-preview:ip', 'coupon-preview:tenant'])('omits coupon previews when %s is exhausted without blocking checkout', async (scope) => {
    const h = await directSalesLinkApp();
    const claim = vi.spyOn(h.base.rateLimitBuckets, 'claim').mockImplementation(async (input) => input.scope !== scope);
    const lookup = vi.spyOn(h.coupons, 'findByCode');
    const headers = { host: 'acme.localhost' };
    const page = await h.app.request('/offer/bundle?code=BUNDLE', { headers });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain('Code BUNDLE:');
    expect(html).not.toContain('Coupon cannot be applied.');
    expect(html).toContain('<form');
    expect(html).toContain('name="couponCode" value="BUNDLE"');
    expect(lookup).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledWith(expect.objectContaining({ scope: 'coupon-preview:ip', key: 'unattributed', limit: h.base.publicRateLimitPolicies.writesPerIp.limit }));
    if (scope === 'coupon-preview:tenant') {
      expect(claim).toHaveBeenCalledWith(expect.objectContaining({ scope, key: acme.id, limit: h.base.publicRateLimitPolicies.writesPerTenant.limit }));
    }
    h.base.payment.ensureCouponPromotion = async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promo-bundle' });
    const checkout = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ couponCode: 'BUNDLE' }),
    });
    expect(checkout.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      promotionCodeId: 'promo-bundle',
      directCheckout: expect.objectContaining({ disclosureMessage: expect.stringMatching(/^Lowest price in the last 30 days: /) }),
    }));
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])('previews a normalized coupon and applies it from %s', async (contentType) => {
    const h = await directSalesLinkApp();
    const lookup = vi.spyOn(h.coupons, 'findByCode');
    h.base.payment.ensureCouponPromotion = async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promo-bundle' });
    const page = await h.app.request('/offer/bundle?code=%20bundle%20', { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('data-coupon-code="BUNDLE"');
    expect(html).toContain('name="couponCode" value="BUNDLE"');
    expect(html).toContain('Code BUNDLE:');
    expect(html).toContain('2.13');
    expect(html).toContain('19.17');
    expect(lookup).toHaveBeenCalledWith(acme.id, 'BUNDLE');
    expect(h.create).not.toHaveBeenCalled();
    expect(h.couponSessions.size).toBe(0);
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType },
      body: contentType === 'application/json' ? JSON.stringify({ couponCode: 'BUNDLE' }) : new URLSearchParams({ couponCode: 'BUNDLE' }).toString(),
    });
    expect(response.status).toBe(contentType === 'application/json' ? 200 : 303);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ promotionCodeId: 'promo-bundle', couponCheckoutSessionId: expect.any(String), priceCents: 2130 }));
    expect([...h.couponSessions.values()]).toMatchObject([{ originalCents: 2130, discountCents: 213, finalCents: 1917 }]);
  });

  it.each(['en', 'pl'] as const)('shows an invalid coupon in %s and still starts checkout without a discount', async (language) => {
    const h = await directSalesLinkApp();
    const settings = await h.base.tenants.findSettings(acme.id);
    if (settings === null) throw new Error('Missing test settings');
    h.base.tenants.findSettings = async () => ({ ...settings, defaultLanguage: language });
    h.coupons.findByCode = async () => null;
    const page = await h.app.request('/offer/bundle?code=UNKNOWN', { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(language === 'pl' ? directSalesLinkCopyPl.couponUnavailable : 'Coupon cannot be applied.');
    expect(html).toContain('<form');
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ couponCode: 'UNKNOWN' }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('promotionCodeId');
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('couponCheckoutSessionId');
  });

  it('does not preview or apply a coupon that exists only in another tenant', async () => {
    const h = await directSalesLinkApp();
    const coupon = await h.coupons.findByCode(acme.id, 'BUNDLE');
    if (coupon === null) throw new Error('Missing test coupon');
    const lookup = vi.spyOn(h.coupons, 'findByCode').mockImplementation(async (tenantId, code) => tenantId === 'tenant-other' && code === 'BUNDLE' ? coupon : null);
    const page = await h.app.request('/offer/bundle?code=BUNDLE', { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Coupon cannot be applied.');
    expect(html).not.toContain('Code BUNDLE:');
    expect(lookup).toHaveBeenCalledWith(acme.id, 'BUNDLE');
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ couponCode: 'BUNDLE' }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('promotionCodeId');
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('couponCheckoutSessionId');
    expect(h.couponSessions.size).toBe(0);
  });

  it('renders the offer page without a coupon line and logs a warning when the coupon selection fails', async () => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    vi.spyOn(h.salesLinks, 'findBySlug').mockResolvedValueOnce(h.link).mockResolvedValue(null);
    const page = await h.app.request('/offer/bundle?code=BUNDLE', { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const html = await page.text();
    expect(html).not.toContain('Code BUNDLE:');
    expect(html).not.toContain('Coupon cannot be applied.');
    expect(html).toContain('name="couponCode" value="BUNDLE"');
    expect(html).toContain('<form');
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('[direct-checkout] Coupon preview unavailable tenant='));
  });

  it('keeps an overlong URL coupon from blocking checkout through the bounded POST contract', async () => {
    const h = await directSalesLinkApp();
    const claim = vi.spyOn(h.base.rateLimitBuckets, 'claim');
    const page = await h.app.request(`/offer/bundle?code=${'X'.repeat(101)}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    expect(claim).not.toHaveBeenCalledWith(expect.objectContaining({ scope: expect.stringMatching(/^coupon-preview:/) }));
    const html = await page.text();
    expect(html).toContain('Coupon cannot be applied.');
    expect(html).not.toContain('name="couponCode"');
    expect(html).toContain('<form');
  });

  it('redirects member-limited coupons with the other query parameters and preserves crawler and SPA behavior', async () => {
    const h = await directSalesLinkApp();
    const coupon = await h.coupons.findByCode(acme.id, 'BUNDLE');
    if (coupon === null) throw new Error('Missing test coupon');
    h.coupons.findByCode = async () => ({ ...coupon, maxRedemptionsPerMember: 1 });
    h.app.get('/offer/:slug', (c) => c.html('<main>Existing checkout</main>'));
    const query = 'code=BUNDLE&utm_source=printed&source=qr';
    const page = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe(`/offer/bundle?${query}&checkout=together`);
    const crawler = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost', 'user-agent': 'facebookexternalhit' } });
    expect(crawler.status).toBe(200);
    const html = await crawler.text();
    expect(html).toContain('property="og:title"');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('Coupon');
    const spa = await h.app.request(`/offer/bundle?${query}&checkout=together`, { headers: { host: 'acme.localhost' } });
    expect(await spa.text()).toBe('<main>Existing checkout</main>');
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'inactive', 'expired'] as const)('renders an HTML error for an %s offer without checkout actions', async (state) => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, defaultLanguage: 'pl' });
    h.salesLinks.findBySlug = async () => state === 'unknown' ? null : {
      ...h.link,
      ...(state === 'inactive' ? { active: false } : { validTo: h.base.clock.nowIso() }),
    };
    const response = await h.app.request(`/offer/${state === 'unknown' ? 'unknown-slug' : 'bundle'}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const html = await response.text();
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<html lang="pl">');
    expect(html).toContain(`<p role="status">${directSalesLinkCopyPl.unavailable}</p>`);
    expect(html).toMatch(new RegExp(`<a href="https?://acme\\.localhost[^"]*/">${directSalesLinkCopyPl.homeLink}</a>`));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<form');
    expect(h.create).not.toHaveBeenCalled();
  });

  it('renders missing legal URLs in the workspace language', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, defaultLanguage: 'pl', termsUrl: null, privacyUrl: null });
    const response = await h.app.request('/offer/bundle', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('<html lang="pl">');
    expect(html).toContain(`<p role="status">${directSalesLinkCopyPl.unavailable}</p>`);
    expect(html).not.toMatch(/terms/i);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('serves escaped offer metadata, a nonce script and noscript form without creating a session on GET', async () => {
    const h = await directSalesLinkApp();
    const response = await h.app.request('/offer/bundle?test=anything', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>Complete bundle</title>');
    expect(html).toContain('property="og:title" content="Complete bundle"');
    expect(html).toContain('rel="icon" href="https://acme.example/icon.png"');
    expect(html).toContain('<noscript><form method="post" action="/api/public/sales-links/bundle/checkout">');
    expect(html).toContain('data-mode="live"');
    expect(html).not.toContain('name="mode"');
    expect(html).not.toContain('<strong>TEST</strong>');
    expect(html).toContain('location.replace(result.data.url)');
    expect(html).toContain('<script nonce="');
    expect(response.headers.get('content-security-policy')).toContain("'nonce-");
    expect(h.create).not.toHaveBeenCalled();
  });

  it('resolves tenant checkout appearance for the redirect card', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings,
      termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy',
      checkoutAppearance: { displayName: 'Acme <"Studio">', logoUrl: 'https://acme.example/checkout-logo.png', buttonColor: '#112233', backgroundColor: '#ddeeff' },
    });
    const response = await h.app.request('/offer/bundle', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>Acme &lt;&quot;Studio&quot;&gt;</h1>');
    expect(html).toContain('src="https://acme.example/checkout-logo.png"');
    expect(html).toContain('style="--accent: #112233; --background: #ddeeff"');
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])('escapes an accepted return query and forwards the return address from %s', async (contentType) => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const returnUrl = 'https://sales.example/offer?section="details"&value=<item>#buy';
    const escapedReturnUrl = 'https://sales.example/offer?section=&quot;details&quot;&amp;value=&lt;item&gt;#buy';
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(`data-return-url="${escapedReturnUrl}"`);
    expect(html).toContain(`<input type="hidden" name="returnUrl" value="${escapedReturnUrl}">`);
    expect(html).not.toContain(returnUrl);
    expect(h.create).not.toHaveBeenCalled();
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType },
      body: contentType === 'application/json' ? JSON.stringify({ returnUrl }) : new URLSearchParams({ returnUrl }).toString(),
    });
    expect(response.status).toBe(contentType === 'application/json' ? 200 : 303);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      cancelUrl: returnUrl,
      successUrl: 'http://acme.localhost:48730/offer/bundle?status=success&purchase_kind=one_time&salesLinkId=bundle-link&session_id={CHECKOUT_SESSION_ID}',
    }));
  });

  it.each([
    'https://untrusted.example/offer',
    'https://sales.example:8443/offer',
    'http://sales.example/offer',
    'javascript:alert(1)',
    '/offer#buy',
  ])('never reflects a rejected return query or sends it to Stripe: %s', async (returnUrl) => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain(returnUrl);
    expect(h.create).not.toHaveBeenCalled();
    for (const contentType of ['application/json', 'application/x-www-form-urlencoded']) {
      const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
        method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType },
        body: contentType === 'application/json' ? JSON.stringify({ returnUrl }) : new URLSearchParams({ returnUrl }).toString(),
      });
      expect(response.status).toBe(contentType === 'application/json' ? 200 : 303);
    }
    expect(h.create).toHaveBeenCalledTimes(2);
    for (const [input] of h.create.mock.calls) expect(input.cancelUrl).toBe('https://sales.example/offer');
  });

  it.each(SURFACE_SCENARIOS)('returns a sales-link buyer to the checkout surface with $name', async (scenario) => {
    const h = await directSalesLinkApp(undefined, scenario);
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: surfaceHostIn(scenario, 'checkout'), 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);
    const checkout = surfaceOriginIn(scenario, 'checkout');
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      successUrl: `${checkout}/offer/bundle?status=success&purchase_kind=one_time&salesLinkId=bundle-link&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${checkout}/offer/bundle?status=cancelled&salesLinkId=bundle-link`,
    }));
  });

  it('ignores a return query when the sales link has no configured return address', async () => {
    const h = await directSalesLinkApp();
    const returnUrl = 'https://sales.example/offer#buy';
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(await page.text()).not.toContain(returnUrl);
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ returnUrl }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      cancelUrl: 'http://acme.localhost:48730/offer/bundle?status=cancelled&salesLinkId=bundle-link',
    }));
  });

  const withExternalStorefront = (h: Awaited<ReturnType<typeof directSalesLinkApp>>, externalOrigin: string) => {
    const current = h.base.tenants.findSettings;
    h.base.tenants.findSettings = async (tenantId) => {
      const stored = await current(tenantId);
      return stored === null ? null : { ...stored, storefront: { mode: 'external', externalOrigin } };
    };
  };

  it.each([undefined, 'https://sales.example/offer'])('honours a return query on the external storefront address with link return address %s', async (cancelReturnUrl) => {
    const h = await directSalesLinkApp(cancelReturnUrl);
    withExternalStorefront(h, 'https://shop.acme.example');
    const returnUrl = 'https://shop.acme.example/courses/bundle#buy';
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`data-return-url="${returnUrl}"`);
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ returnUrl }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cancelUrl: returnUrl }));
  });

  it.each([
    'https://shop.studio.example/courses/bundle',
    'https://shop.acme.example.studio.example/courses/bundle',
    'https://evil-shop.acme.example/courses/bundle',
    'https://shop.acme.example@studio.example/courses/bundle',
    'https://user@shop.acme.example/courses/bundle',
    'https://shop.acme.example:8443/courses/bundle',
    'http://shop.acme.example/courses/bundle',
    'https://shop.acme.example./courses/bundle',
  ])('rejects a return query off the external storefront address on /offer: %s', async (returnUrl) => {
    const h = await directSalesLinkApp();
    withExternalStorefront(h, 'https://shop.acme.example');
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain('data-return-url="https://');
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ returnUrl }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      cancelUrl: 'http://acme.localhost:48730/offer/bundle?status=cancelled&salesLinkId=bundle-link',
    }));
  });

  it('stops accepting the external storefront address while another workspace has its host as a domain and accepts it again once that row is gone', async () => {
    const h = await directSalesLinkApp();
    withExternalStorefront(h, 'https://shop.acme.example');
    const lookup = h.base.tenantDomains.findAnyByDomain;
    let foreignRow = false;
    h.base.tenantDomains.findAnyByDomain = async (domain) => foreignRow && domain === 'shop.acme.example'
      ? tenantDomainFixture({ id: 'globex-shop', tenantId: globex.id, domain })
      : lookup(domain);
    const returnUrl = 'https://shop.acme.example/courses/bundle';
    const offer = async () => (await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } })).text();
    const salesLinkCheckout = () => h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ returnUrl }),
    });
    const hostedCheckout = async () => (await h.app.request(API_PATHS.checkoutSession, {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ productId: 'print', email: 'buyer@example.test', termsAccepted: true, cancelUrl: returnUrl }),
    })).json();
    const publishedOrigins = async () => (await h.app.request(API_PATHS.publicPaymentConfig, { headers: { host: 'acme.localhost' } })).json();

    foreignRow = true;
    expect(await offer()).not.toContain('data-return-url="https://');
    expect((await salesLinkCheckout()).status).toBe(200);
    expect(h.create).toHaveBeenLastCalledWith(expect.objectContaining({ cancelUrl: 'http://acme.localhost:48730/offer/bundle?status=cancelled&salesLinkId=bundle-link' }));
    expect(await hostedCheckout()).toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('cancelUrl') } });
    expect(await publishedOrigins()).toMatchObject({ ok: true, data: { checkoutReturnOrigins: [] } });

    foreignRow = false;
    expect(await offer()).toContain(`data-return-url="${returnUrl}"`);
    expect((await salesLinkCheckout()).status).toBe(200);
    expect(h.create).toHaveBeenLastCalledWith(expect.objectContaining({ cancelUrl: returnUrl }));
    expect(await hostedCheckout()).toMatchObject({ ok: true });
    expect(await publishedOrigins()).toMatchObject({ ok: true, data: { checkoutReturnOrigins: ['https://shop.acme.example'] } });
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])('rejects an oversized return address from %s before creating a session', async (contentType) => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const prefix = 'https://sales.example/';
    const returnUrl = `${prefix}${'a'.repeat(2001 - prefix.length)}`;
    const page = await h.app.request(`/offer/bundle?return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(await page.text()).not.toContain(returnUrl);
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType },
      body: contentType === 'application/json' ? JSON.stringify({ returnUrl }) : new URLSearchParams({ returnUrl }).toString(),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each(['facebookexternalhit', 'Twitterbot', 'LinkedInBot', 'Slackbot', 'Discordbot', 'WhatsApp', 'TelegramBot', 'Googlebot', 'redditbot', 'Applebot'])('does not expose checkout actions to %s', async (userAgent) => {
    const h = await directSalesLinkApp();
    const headers = { host: 'acme.localhost', 'user-agent': userAgent };
    for (const query of ['', '?test', '?mode=test', '?checkout=together', '?status=success', '?status=cancelled']) {
      const response = await h.app.request(`/offer/bundle${query}`, { headers });
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(html).toContain('property="og:title" content="Complete bundle"');
      expect(html).not.toContain('<script');
      expect(html).not.toContain('<form');
    }
    const submission = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
    expect(submission.status).toBe(403);
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])('captures validated campaign parameters from the offer and %s submission', async (contentType) => {
    const h = await directSalesLinkApp();
    const query = 'utm_source=meta&utm_medium=paid&fbclid=X&gclid=%3Cinvalid%3E';
    const page = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
    const html = await page.text();
    expect(html).toContain('name="utm_source" value="meta"');
    expect(html).toContain('name="utm_medium" value="paid"');
    expect(html).toContain('name="fbclid" value="X"');
    expect(html).not.toContain('name="gclid"');
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType },
      body: contentType === 'application/json'
        ? JSON.stringify({ attribution: { utmSource: ' meta ', utmMedium: 'paid', fbclid: 'X', gclid: '<invalid>', capturedAt: '2020-01-01T00:00:00.000Z' } })
        : query,
    });
    expect(response.status).toBe(contentType === 'application/json' ? 200 : 303);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attribution: {
      utmSource: 'meta', utmMedium: 'paid', fbclid: 'X', capturedAt: h.base.clock.nowIso(),
    } }));
  });

  it('creates one live session and redirects empty noscript submissions', async () => {
    const h = await directSalesLinkApp();
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://checkout.local/cs');
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: 'live', language: 'en', salesLinkId: 'bundle-link',
      directCheckout: { termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy', termsAcceptanceMessage: 'I accept the [Terms](https://acme.example/terms) and the [Privacy policy](https://acme.example/privacy).' },
      cancelUrl: expect.stringContaining('status=cancelled'),
      lines: [expect.objectContaining({ productId: 'print' }), expect.objectContaining({ productId: 'digital' })],
    }));
  });

  it.each(['staff', 'anonymous', 'no-session', 'revoked', 'other-tenant'] as const)('ignores all direct mode hints and staff test cookies for %s', async (actor) => {
    const h = await directSalesLinkApp();
    const authenticated = vi.fn(async () => actor === 'anonymous' ? null : ({ sessionId: 'session-1', userId: 'staff-user', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null }));
    h.base.authPort.getAuthenticatedUser = authenticated;
    const staffGrant = vi.fn(async () => actor === 'revoked' ? null : ({ tenant: acme, staffRole: 'admin' as const, source: 'direct' as const }));
    h.base.tenantAccess.findStaffGrant = staffGrant;
    const decrypt = vi.fn((stored: { ciphertext: string }) => ok(stored.ciphertext));
    h.base.secretCrypto.decrypt = decrypt;
    const findKey = vi.fn<AppDeps['tenantSecrets']['findByKey']>(async (tenantId, key) => ({ id: key, tenantId, key, ciphertext: key.startsWith('stripe.test') ? 'rk_test_slot' : 'rk_live_slot', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() }));
    h.base.tenantSecrets.findByKey = findKey;
    const payload = { userId: 'staff-user', tenantId: actor === 'other-tenant' ? 'another-tenant' : acme.id, expiresAt: Date.parse(h.base.clock.nowIso()) + 60_000 };
    const ciphertext = JSON.stringify(payload);
    const cookie = `together_stripe_test=${encodeURIComponent(JSON.stringify({ ciphertext, iv: 'iv', authTag: 'tag' }))}`;
    const headers = { host: 'acme.localhost', 'content-type': 'application/json', ...(actor === 'no-session' ? {} : { cookie }) };
    const ensureUser = vi.spyOn(h.base.authPort, 'ensureUser');
    const createMember = vi.spyOn(h.base.members, 'create');
    for (const query of ['?test', '?test=anything', '?mode=test', '?test=false&mode=live']) {
      const page = await h.app.request(`/offer/bundle${query}`, { headers });
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('data-mode="live"');
      expect(html).not.toContain('<strong>TEST</strong>');
    }
    expect(findKey).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers, body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { url: 'https://checkout.local/cs' } });
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'live', directCheckout: expect.objectContaining({ termsUrl: 'https://acme.example/terms' }) }));
    expect(authenticated).not.toHaveBeenCalled();
    expect(staffGrant).not.toHaveBeenCalled();
    expect(ensureUser).not.toHaveBeenCalled();
    expect(createMember).not.toHaveBeenCalled();
    expect(findKey.mock.calls.every(([, key]) => !key.startsWith('stripe.test'))).toBe(true);
    expect(decrypt).not.toHaveBeenCalledWith(expect.objectContaining({ ciphertext }));
    expect(h.orders).toHaveLength(0);
    expect([...h.snapshots.values()]).toMatchObject([{ tenantId: acme.id, mode: 'live', providerSessionId: 'cs' }]);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(h.grants).toHaveLength(0);
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])('rejects obsolete mode fields in %s without creating a payment', async (contentType) => {
    const h = await directSalesLinkApp();
    const findKey = vi.spyOn(h.base.tenantSecrets, 'findByKey');
    const decrypt = vi.spyOn(h.base.secretCrypto, 'decrypt');
    for (const mode of ['test', 'live']) {
      const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
        method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType, cookie: 'together_stripe_test=obsolete-session' },
        body: contentType === 'application/json' ? JSON.stringify({ mode }) : `mode=${mode}`,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(h.create).not.toHaveBeenCalled();
    expect(findKey).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('returns a JSON checkout URL and rate-limits creation per IP', async () => {
    const h = await directSalesLinkApp();
    h.base.publicRateLimitPolicies.writesPerIp = { limit: 1, windowMs: 60_000 };
    let ipClaims = 0;
    h.base.rateLimitBuckets.claim = async ({ scope, limit }) => scope !== 'public-write:ip' || ++ipClaims <= limit;
    const request = () => h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}' });
    const response = await request();
    expect(await response.json()).toEqual({ ok: true, data: { url: 'https://checkout.local/cs' } });
    expect((await request()).status).toBe(429);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('keeps consent-bearing offers on the Together checkout and return pages out of redirect loops', async () => {
    const h = await directSalesLinkApp();
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.checkoutConsentDefinitionIds = ['marketing'];
    h.app.get('/offer/:slug', (c) => c.html('<main>Existing checkout</main>'));
    const response = await h.app.request('/offer/bundle', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?checkout=together');
    for (const query of ['checkout=together', 'status=success', 'status=cancelled']) {
      const page = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
      expect(await page.text()).toBe('<main>Existing checkout</main>');
    }
    expect(h.create).not.toHaveBeenCalled();
  });

  it('keeps offers with a shipped product on the Together checkout instead of the Stripe handoff', async () => {
    const h = await directSalesLinkApp();
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.type = 'physical';
    item.deliveryMethod = 'shipping';
    h.app.get('/offer/:slug', (c) => c.html('<main>Existing checkout</main>'));
    const response = await h.app.request('/offer/bundle?utm_source=meta', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?utm_source=meta&checkout=together');
    const page = await h.app.request('/offer/bundle?checkout=together', { headers: { host: 'acme.localhost' } });
    expect(await page.text()).toBe('<main>Existing checkout</main>');
    const handoff = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}' });
    expect(handoff.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('keeps offers with product safety information on the Together checkout instead of the Stripe handoff', async () => {
    const h = await directSalesLinkApp();
    const item = h.products[0];
    if (item === undefined) throw new Error('Missing test product');
    expect(item).toMatchObject({ type: 'physical', deliveryMethod: 'pickup' });
    expect(item.checkoutConsentDefinitionIds ?? []).toEqual([]);
    item.compliance = {
      manufacturerName: 'Maker', manufacturerAddress: 'Main Street 1, Warsaw', manufacturerEmail: 'maker@example.com',
      manufacturerOutsideEu: false, modelIdentifier: 'M-1', safetyWarnings: 'Keep away from fire.',
    };
    h.app.get('/offer/:slug', (c) => c.html('<main>Existing checkout</main>'));
    const response = await h.app.request('/offer/bundle?utm_source=meta', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?utm_source=meta&checkout=together');
    const page = await h.app.request('/offer/bundle?checkout=together', { headers: { host: 'acme.localhost' } });
    expect(await page.text()).toBe('<main>Existing checkout</main>');
    const handoff = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}' });
    expect(handoff.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('keeps offers with a personalisation on the Together checkout instead of the Stripe handoff', async () => {
    const h = await directSalesLinkApp();
    const item = h.products[0];
    if (item === undefined) throw new Error('Missing test product');
    item.personalization = { label: 'Add an engraving', description: '', inputLabel: 'Engraving text', maxLength: 200, condition: null };
    h.app.get('/offer/:slug', (c) => c.html('<main>Existing checkout</main>'));
    const response = await h.app.request('/offer/bundle?utm_source=meta', { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?utm_source=meta&checkout=together');
    const handoff = await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}' });
    expect(handoff.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('omits a rejected return address from the consent fallback redirect', async () => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.checkoutConsentDefinitionIds = ['marketing'];
    const returnUrl = 'https://untrusted.example/offer';
    const response = await h.app.request(`/offer/bundle?source=printed&return=${encodeURIComponent(returnUrl)}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?source=printed&checkout=together');
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each([
    'https://untrusted.example/offer',
    'http://sales.example/offer',
    'javascript:alert(1)',
  ])('keeps only the accepted first return address in the consent fallback: %s', async (rejectedReturnUrl) => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.checkoutConsentDefinitionIds = ['marketing'];
    const returnUrl = 'https://sales.example/details';
    const query = new URLSearchParams({ source: 'printed', return: returnUrl });
    query.append('return', rejectedReturnUrl);
    query.append('return', 'https://sales.example/another');
    const response = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`/offer/bundle?${new URLSearchParams({ source: 'printed', return: returnUrl, checkout: 'together' })}`);
    expect(h.create).not.toHaveBeenCalled();
  });

  it('removes every return parameter when the first is rejected in the consent fallback', async () => {
    const h = await directSalesLinkApp('https://sales.example/offer');
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.checkoutConsentDefinitionIds = ['marketing'];
    const query = new URLSearchParams({ source: 'printed', return: 'javascript:alert(1)' });
    query.append('return', 'https://sales.example/details');
    const response = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/offer/bundle?source=printed&checkout=together');
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each([true, false])('ignores anonymous test selection through the consent fallback with configured key: %s', async (configured) => {
    const h = await directSalesLinkApp();
    const item = h.products[1];
    if (item === undefined) throw new Error('Missing test product');
    item.checkoutConsentDefinitionIds = ['marketing'];
    if (configured) {
      h.base.tenantSecrets.findByKey = async (tenantId, key) => ({ id: key, tenantId, key, ciphertext: 'cipher', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() });
    }
    const headers = { host: 'acme.localhost', 'content-type': 'application/json' };
    const ensureUser = vi.spyOn(h.base.authPort, 'ensureUser');
    const createMember = vi.spyOn(h.base.members, 'create');
    const fallback = await h.app.request('/offer/bundle?test=anything', { headers });
    expect(fallback.headers.get('location')).toBe('/offer/bundle?test=anything&checkout=together');
    const config = await h.app.request(API_PATHS.publicPaymentConfig, { headers });
    expect(await config.json()).toMatchObject({ data: { canTest: false, testEnabled: false } });
    const response = await h.app.request(API_PATHS.checkoutSession, { method: 'POST', headers,
      body: JSON.stringify({ productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', termsAccepted: true }),
    });
    expect(await response.json()).toMatchObject({ ok: true });
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'live', customerEmail: 'buyer@example.test' }));
    expect(ensureUser).not.toHaveBeenCalled();
    expect(createMember).not.toHaveBeenCalled();
    expect(h.orders).toHaveLength(0);
    expect(h.grants).toHaveLength(0);
  });

  it.each([false, true])('never provisions the supplied third-party identity with the staff test switch enabled: %s', async (enabled) => {
    const h = await directSalesLinkApp();
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'staff-user', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null });
    h.base.tenantAccess.findStaffGrant = async () => ({ tenant: acme, staffRole: 'admin', source: 'direct' });
    h.base.secretCrypto.encrypt = (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' });
    h.base.secretCrypto.decrypt = (stored) => ok(stored.ciphertext);
    h.base.tenantSecrets.findByKey = async (tenantId, key) => ({ id: key, tenantId, key, ciphertext: key.startsWith('stripe.test') ? 'rk_test_slot' : 'rk_live_slot', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() });
    const headers = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json', cookie: 'session=staff' };
    const ensureUser = vi.spyOn(h.base.authPort, 'ensureUser');
    const createMember = vi.spyOn(h.base.members, 'create');
    if (enabled) {
      const response = await h.app.request(API_PATHS.stripeTestSession, { method: 'POST', headers, body: '{"enabled":true}' });
      expect(response.status).toBe(200);
      headers.cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    }
    const response = await h.app.request(API_PATHS.checkoutSession, { method: 'POST', headers,
      body: JSON.stringify({ productId: 'print', salesLinkSlug: 'bundle', email: 'third-party@example.test', termsAccepted: true }),
    });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: enabled ? 'test' : 'live', customerEmail: enabled ? 'staff@example.test' : 'third-party@example.test' }));
    expect(ensureUser).not.toHaveBeenCalledWith('third-party@example.test');
    expect(createMember).not.toHaveBeenCalledWith(acme.id, expect.objectContaining({ email: 'third-party@example.test' }));
    if (enabled) {
      expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ cancelUrl: expect.stringContaining('status=cancelled&checkout=together') }));
      expect(ensureUser).toHaveBeenCalledWith('staff@example.test');
      expect(createMember).toHaveBeenCalledWith(acme.id, expect.objectContaining({ email: 'staff@example.test' }));
      expect(h.orders).toMatchObject([{ mode: 'test', status: 'pending', salesLinkId: 'bundle-link' }]);
    } else {
      expect(ensureUser).not.toHaveBeenCalled();
      expect(createMember).not.toHaveBeenCalled();
      expect(h.orders).toHaveLength(0);
    }
  });

  it.each(['both', 'terms', 'privacy'] as const)('blocks every sales-link checkout when %s legal URLs are missing', async (missing) => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings,
      termsUrl: missing === 'privacy' ? 'https://acme.example/terms' : null,
      privacyUrl: missing === 'terms' ? 'https://acme.example/privacy' : null,
    });
    const capture = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const createMember = vi.spyOn(h.base.members, 'create');
    const headers = { host: 'acme.localhost', 'content-type': 'application/json' };
    for (const query of ['', '?checkout=together']) {
      const response = await h.app.request(`/offer/bundle${query}`, { headers });
      expect(response.status).toBe(503);
      const html = await response.text();
      expect(html).toContain(`<p role="status">${directSalesLinkCopyEn.unavailable}</p>`);
      expect(html).not.toContain('terms and privacy URLs');
      expect(html).not.toContain('<script');
      expect(html).not.toContain('<form');
    }
    for (const payload of [{ productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', termsAccepted: true },
      { productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test', termsAccepted: true }]) {
      const response = await h.app.request(API_PATHS.checkoutSession, { method: 'POST', headers, body: JSON.stringify(payload) });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect((await h.app.request('/api/public/sales-links/bundle/checkout', { method: 'POST', headers, body: '{}' })).status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    expect(createMember).not.toHaveBeenCalled();
    expect(h.orders).toHaveLength(0);
    expect(h.grants).toHaveLength(0);
  });
});

describe('workspace checkout terms collected by Stripe', () => {
  const headers = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json' };
  const stripeTerms = {
    termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy',
    termsAcceptanceMessage: 'I accept the [Terms](https://acme.example/terms) and the [Privacy policy](https://acme.example/privacy).',
  };
  const billing = { nip: '5260250274', companyName: 'Buyer Company', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  const start = (h: Awaited<ReturnType<typeof directSalesLinkApp>>, body: Record<string, unknown>, extra: Record<string, string> = {}) =>
    h.app.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });

  it.each([
    ['sales link', { productId: 'print', salesLinkSlug: 'bundle' }],
    ['single product', { productId: 'digital' }],
  ])('starts the %s checkout without page terms or an email and lets Stripe collect both', async (_case, selection) => {
    const h = await directSalesLinkApp();
    const capture = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const response = await start(h, { ...selection, billing, marketingConsentDefinitionIds: ['marketing'] });
    expect(response.status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'live', stripeTerms, checkoutConsentCaptureId: expect.any(String) }));
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('customerEmail');
    expect(capture).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({
      id: h.create.mock.calls[0]?.[0].checkoutConsentCaptureId,
      capture: expect.objectContaining({ termsAccepted: false, selectedDefinitionIds: ['marketing'], billing, invoiceRequested: true }),
    }));
  });

  const cartProductId = '00000000-0000-4000-8000-000000000001';
  it.each([
    { selection: { productId: 'digital' }, invoiceRequested: false },
    { selection: { lines: [{ productId: cartProductId, quantity: 1 }] }, invoiceRequested: true },
  ])('captures the explicit invoice choice on product and cart checkouts ($invoiceRequested)', async ({ selection, invoiceRequested }) => {
    const h = await directSalesLinkApp();
    h.products.push({ ...product({ id: cartProductId, tenantId: acme.id, title: 'Cart download', published: true }), type: 'digital_download', priceCents: 1080, vatRate: 8 });
    const capture = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const response = await start(h, { ...selection, email: 'buyer@example.test', termsAccepted: true, invoiceRequested });
    expect(response.status).toBe(200);
    expect(capture).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({ capture: expect.objectContaining({ invoiceRequested }) }));
  });

  it.each([{ productId: 'digital' }, { lines: [{ productId: cartProductId, quantity: 1 }] }])('rejects conflicting billing and invoice choice on %o', async (selection) => {
    const h = await directSalesLinkApp();
    const response = await start(h, { ...selection, invoiceRequested: false, billing });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'billing requires invoiceRequested to be true or omitted' } });
  });

  it('passes Stripe terms and captures legal URLs for a staff test-mode sales-link checkout', async () => {
    const h = await directSalesLinkApp();
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'staff-user', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null });
    h.base.tenantAccess.findStaffGrant = async () => ({ tenant: acme, staffRole: 'admin', source: 'direct' });
    h.base.secretCrypto.encrypt = (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' });
    h.base.secretCrypto.decrypt = (stored) => ok(stored.ciphertext);
    h.base.tenantSecrets.findByKey = async (tenantId, key) => ({ id: key, tenantId, key, ciphertext: key.startsWith('stripe.test') ? 'rk_test_slot' : 'rk_live_slot', iv: 'iv', authTag: 'tag', maskedPreview: 'masked', updatedAt: h.base.clock.nowIso() });
    const capture = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const enabled = await h.app.request(API_PATHS.stripeTestSession, { method: 'POST',
      headers: { ...headers, cookie: 'session=staff' }, body: '{"enabled":true}' });
    expect(enabled.status).toBe(200);
    const cookie = enabled.headers.get('set-cookie')?.split(';')[0] ?? '';
    const response = await start(h, { productId: 'print', salesLinkSlug: 'bundle' }, { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: 'test', salesLinkId: 'bundle-link', customerEmail: 'staff@example.test', stripeTerms,
      checkoutConsentCaptureId: expect.any(String),
    }));
    expect(capture).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({
      id: h.create.mock.calls[0]?.[0].checkoutConsentCaptureId,
      capture: expect.objectContaining({ termsAccepted: false, termsUrl: stripeTerms.termsUrl, privacyUrl: stripeTerms.privacyUrl }),
    }));
    expect(h.orders).toMatchObject([{ mode: 'test', status: 'pending', salesLinkId: 'bundle-link' }]);
  });

  it('writes the terms text in the checkout language', async () => {
    const h = await directSalesLinkApp();
    expect((await start(h, { productId: 'print', salesLinkSlug: 'bundle', language: 'pl' })).status).toBe(200);
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ stripeTerms: { ...stripeTerms,
      termsAcceptanceMessage: directSalesLinkCopyPl.termsAcceptanceMessage({ termsUrl: stripeTerms.termsUrl, privacyUrl: stripeTerms.privacyUrl }) } }));
  });

  it.each([
    ['sales link', { productId: 'print', salesLinkSlug: 'bundle' }],
    ['single product', { productId: 'digital' }],
  ])('passes the signed-in buyer email to Stripe on the %s checkout', async (_case, selection) => {
    const h = await directSalesLinkApp();
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'buyer-user', email: 'member@example.test', name: 'Member', emailVerified: true, image: null });
    expect((await start(h, selection, { cookie: 'session=buyer' })).status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stripeTerms, customerEmail: 'member@example.test' }));
  });

  it('keeps an email the buyer typed over the signed-in one', async () => {
    const h = await directSalesLinkApp();
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'buyer-user', email: 'member@example.test', name: 'Member', emailVerified: true, image: null });
    expect((await start(h, { productId: 'digital', email: 'gift@example.test' }, { cookie: 'session=buyer' })).status).toBe(200);
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ customerEmail: 'gift@example.test' }));
  });

  it.each([
    ['sales link', { productId: 'print', salesLinkSlug: 'bundle' }],
    ['single product', { productId: 'digital' }],
  ])('answers a Stripe account without a Dashboard terms URL on the %s checkout so the page can collect the terms, releasing the stock hold', async (_case, selection) => {
    const h = await directSalesLinkApp();
    const stock = createStockRepositoryFake();
    stock.track(acme.id, selection.productId, 1);
    h.base.stock = stock.repository;
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(stripeTermsUrlMissing()));
    const refused = await start(h, selection);
    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'integration_not_configured', details: { paymentRefusal: 'stripe_terms_url_missing' } } });
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stripeTerms }));
    expect(stock.levels.get(acme.id, selection.productId)).toMatchObject({ onHand: 1, reserved: 0 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Stripe refused to collect the terms without a Dashboard terms URL; the page collects them instead tenant=${acme.id}`));
    const unaccepted = await start(h, { ...selection, termsOnPage: true, email: 'buyer@example.test' });
    expect(unaccepted.status).toBe(400);
    expect(await unaccepted.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Accepting the terms and privacy policy is required' } });
    expect(h.create).toHaveBeenCalledTimes(1);
    const capture = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    const retried = await start(h, { ...selection, termsOnPage: true, termsAccepted: true, email: 'buyer@example.test' });
    expect(retried.status).toBe(200);
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.create.mock.calls[1]?.[0]).not.toHaveProperty('stripeTerms');
    expect(h.create.mock.calls[1]?.[0]).toMatchObject({ customerEmail: 'buyer@example.test', checkoutConsentCaptureId: expect.any(String) });
    expect(capture).toHaveBeenCalledExactlyOnceWith(acme.id, expect.objectContaining({
      id: h.create.mock.calls[1]?.[0].checkoutConsentCaptureId,
      capture: expect.objectContaining({ termsAccepted: true }),
    }));
    expect(stock.levels.get(acme.id, selection.productId)).toMatchObject({ onHand: 1, reserved: 1 });
  });

  it('refuses the page-terms flag on a cart checkout', async () => {
    const h = await directSalesLinkApp();
    const refused = await start(h, { lines: [{ productId: 'digital', quantity: 1 }], email: 'buyer@example.test', termsAccepted: true, termsOnPage: true });
    expect(refused.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each([
    ['script', 'application/json', JSON.stringify({ attribution: { utmSource: 'newsletter' } })],
    ['form', 'application/x-www-form-urlencoded', 'utm_source=newsletter'],
  ])('sends a %s direct handoff refused for a missing Dashboard terms URL to the workspace checkout page in page-terms mode', async (_case, contentType, body) => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(stripeTermsUrlMissing()));
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType }, body,
    });
    const target = contentType === 'application/json'
      ? z.object({ data: z.object({ url: z.string() }) }).parse(await response.json()).data.url : response.headers.get('location') ?? '';
    expect(response.status).toBe(contentType === 'application/json' ? 200 : 303);
    const url = new URL(target);
    expect(url.pathname).toBe('/offer/bundle');
    expect(Object.fromEntries(url.searchParams)).toEqual({ utm_source: 'newsletter', checkout: 'together', terms: 'page' });
    expect(h.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ directCheckout: expect.objectContaining({ termsUrl: stripeTerms.termsUrl }) }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[direct-checkout] Stripe refused to collect the terms without a Dashboard terms URL; sending the buyer to the workspace checkout page tenant=${acme.id}`));
  });

  it('returns a constant public error without provider diagnostics', async () => {
    const h = await directSalesLinkApp();
    h.create.mockResolvedValueOnce(err(appError('integration_unavailable', 'Provider diagnostic', {
      trace: 'cs_live_Fixture123_secret_FixtureToken123',
    })));
    const response = await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: '{}',
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toStrictEqual({ ok: false, error: {
      code: 'integration_unavailable',
      message: 'The payment could not be started; try again later',
      details: { paymentRefusal: 'checkout_payment_unavailable' },
    } });
  });

  it('keeps the terms on the page for a workspace with only one legal URL', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, termsUrl: 'https://acme.example/terms', privacyUrl: null });
    const refused = await start(h, { productId: 'digital' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Accepting the terms and privacy policy is required' } });
    expect(h.create).not.toHaveBeenCalled();
    expect((await start(h, { productId: 'digital', termsAccepted: true })).status).toBe(200);
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('stripeTerms');
  });

  it('keeps a workspace without legal URLs on its terms-free checkout', async () => {
    const h = await directSalesLinkApp();
    h.base.tenants.findSettings = async () => ({ ...h.settings, termsUrl: null, privacyUrl: null });
    h.base.authPort.getAuthenticatedUser = async () => ({ sessionId: 'session-1', userId: 'buyer-user', email: 'member@example.test', name: 'Member', emailVerified: true, image: null });
    expect((await start(h, { productId: 'digital' }, { cookie: 'session=buyer' })).status).toBe(200);
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('stripeTerms');
    expect(h.create.mock.calls[0]?.[0]).not.toHaveProperty('customerEmail');
  });
});

describe('tenant team HTTP surface', () => {
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };

  it.each(['staff', 'member'] as const)('refuses every team operation for %s', async (scope) => {
    const list = vi.fn(async () => []);
    const inviteAdmin = vi.fn(async () => true);
    const removeAdmin = vi.fn(async () => true);
    const app = scopedApp(scope, { overrides: { team: { ...deps().team, list, inviteAdmin, removeAdmin } } });
    for (const [path, method, body] of [
      [API_PATHS.tenantTeam, 'GET', undefined],
      [API_PATHS.tenantTeamAdd, 'POST', JSON.stringify({ email: 'admin@example.test' })],
      [API_PATHS.tenantTeamRemove, 'POST', JSON.stringify({ userId: 'admin-1' })],
    ] as const) {
      const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body }) });
      expect(response.status).toBe(403);
    }
    expect(list).not.toHaveBeenCalled();
    expect(inviteAdmin).not.toHaveBeenCalled();
    expect(removeAdmin).not.toHaveBeenCalled();
  });

  it('lets an owner list, add, and remove with audit and mail delivery', async () => {
    const members = [{ userId: 'admin-1', email: 'admin@example.test', name: null, role: 'admin' as const, status: 'active' as const }];
    const base = deps();
    const requestMagicLink = vi.fn(async () => undefined);
    const audits: TenantAuditEventInput[] = [];
    const app = scopedApp('owner', { overrides: {
      team: { ...base.team, list: async () => members,
        inviteAdmin: async (_tenantId, _userId, _email, _id, audit) => { audits.push(audit); return true; },
        removeAdmin: async (_tenantId, _userId, audit) => { audits.push(audit); return true; } },
      authPort: { ...base.authPort,
        getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'user@acme.test', name: 'User', emailVerified: true, image: null }),
        ensureUser: async () => ({ userId: 'admin-1', created: false }),
        findUserByEmail: async () => ({ userId: 'admin-1', emailVerified: true }), requestMagicLink },
    } });
    const listed = await app.request(API_PATHS.tenantTeam, { headers });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ data: { members } });
    const added = await app.request(API_PATHS.tenantTeamAdd, { method: 'POST', headers, body: JSON.stringify({ email: ' ADMIN@EXAMPLE.TEST ' }) });
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ data: { status: 'invitation_sent' } });
    expect(requestMagicLink).toHaveBeenCalledWith(expect.objectContaining({ email: 'admin@example.test', tenantId: acme.id }));
    const removed = await app.request(API_PATHS.tenantTeamRemove, { method: 'POST', headers, body: JSON.stringify({ userId: 'admin-1' }) });
    expect(removed.status).toBe(200);
    expect(audits).toEqual([
      expect.objectContaining({ kind: 'team.admin_invited', tenantId: acme.id }),
      expect.objectContaining({ kind: 'team.admin_removed', tenantId: acme.id }),
    ]);
  });

  it('rejects malformed administrator email without creating an invitee or granting access', async () => {
    const base = deps();
    const ensureUser = vi.fn(base.authPort.ensureUser);
    const requestMagicLink = vi.fn(base.authPort.requestMagicLink);
    const inviteAdmin = vi.fn(async () => true);
    const app = scopedApp('owner', { overrides: {
      team: { ...base.team, inviteAdmin },
      authPort: { ...base.authPort,
        getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'user@acme.test', name: 'User', emailVerified: true, image: null }),
        ensureUser, requestMagicLink },
    } });
    const response = await app.request(API_PATHS.tenantTeamAdd, {
      method: 'POST', headers, body: JSON.stringify({ email: 'invalid' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(ensureUser.mock.calls).toEqual([['user@acme.test']]);
    expect(requestMagicLink).not.toHaveBeenCalled();
    expect(inviteAdmin).not.toHaveBeenCalled();
  });

  it('returns byte-identical responses for verified, unverified, and unknown addresses', async () => {
    const responses: string[] = [];
    for (const state of ['verified', 'unverified', 'unknown']) {
      const base = deps();
      const inviteAdmin = vi.fn(async () => true);
      const requestMagicLink = vi.fn(async () => undefined);
      const app = scopedApp('owner', { overrides: {
        team: { ...base.team, inviteAdmin },
        authPort: { ...base.authPort,
          getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'user@acme.test', name: 'User', emailVerified: true, image: null }),
          ensureUser: async () => ({ userId: `${state}-user`, created: state === 'unknown' }),
          findUserByEmail: async () => state === 'unknown' ? null : ({ userId: `${state}-user`, emailVerified: state === 'verified' }),
          requestMagicLink },
      } });
      const response = await app.request(API_PATHS.tenantTeamAdd, {
        method: 'POST', headers, body: JSON.stringify({ email: `${state}@example.test` }),
      });
      expect(response.status).toBe(200);
      responses.push(await response.text());
      expect(inviteAdmin).toHaveBeenCalledOnce();
      expect(requestMagicLink).toHaveBeenCalledOnce();
    }
    expect(new Set(responses)).toEqual(new Set([JSON.stringify({ ok: true, data: { status: 'invitation_sent' } })]));
  });
});

describe('image upload publication boundary', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const headers = { host: 'acme.localhost:48730', 'content-type': 'application/json' };
  const storageSecret = JSON.stringify({
    provider: 'minio', endpoint: 'https://storage.example.test', region: 'us-east-1',
    bucket: 'private-assets', accessKeyId: 'key', secretAccessKey: 'secret',
  });

  it.each([
    ['logo', 'owner', API_PATHS.brandingAssetUpload, API_PATHS.brandingAssetComplete],
    ['course-cover', 'staff', API_PATHS.courseCoverUpload, API_PATHS.courseCoverComplete],
    ['product-cover', 'staff', API_PATHS.productCoverUpload, API_PATHS.productCoverComplete],
    ['product-image', 'staff', API_PATHS.productImageUpload, API_PATHS.productImageComplete],
    ['avatar', 'member', API_PATHS.avatarUpload, API_PATHS.avatarComplete],
  ] as const)('keeps %s candidates private and publishes only server-owned bytes', async (kind, role, uploadPath, completePath) => {
    const base = deps();
    const objects = new Map<string, Uint8Array>();
    const storage = {
      ...base.storage,
      head: async ({ url }: { url: string }) => ok({ sizeBytes: objects.get(url)?.byteLength ?? 0 }),
      getObject: async ({ url }: { url: string }) => {
        const bytes = objects.get(url);
        return bytes === undefined ? err(notFound('missing')) : ok(new Uint8Array(bytes));
      },
      putObject: async ({ url, body }: { url: string; body: Uint8Array }) => {
        objects.set(url, new Uint8Array(body));
        return ok(undefined);
      },
      delete: async ({ url }: { url: string }) => { objects.delete(url); return ok({ deleted: true as const }); },
    };
    const app = scopedApp(role, { overrides: {
      storage, ids: { nextId: () => id }, secretResolver: { resolve: async () => ok(storageSecret) },
      avatarImages: createAvatarImageProcessor(storage),
    } });
    const source = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQokWMwTptJEmIY1ZA2GkrGwzVpAABIfDIQjwcm5wAAAABJRU5ErkJggg==', 'base64');
    const upload = await app.request(uploadPath, {
      method: 'POST', headers,
      body: JSON.stringify({ kind, fileName: 'image.png', contentType: 'image/png', sizeBytes: source.byteLength }),
    });
    expect(upload.status).toBe(200);
    const envelope = envelopeSchema(imageAssetUploadOutputSchema).parse(await upload.json());
    if (!envelope.ok) throw new Error('Expected upload');
    const { key, servePath, upload: candidate } = envelope.data;
    expect(key).toBe(`image-asset-candidates/${acme.id}/${kind}/${id}.png`);
    objects.set(candidate.url, source);
    const before = await app.request(servePath, { headers });
    if (kind === 'avatar') {
      expect(before.status).toBe(404);
    } else {
      expect(before.status).toBe(302);
      const target = new URL(before.headers.get('location') ?? '');
      target.search = '';
      expect(objects.has(target.toString())).toBe(false);
    }
    expect((await app.request(`/api/public/assets/image-asset-candidates/${id}.png`, { headers })).status).toBe(404);
    const complete = await app.request(completePath, { method: 'POST', headers, body: JSON.stringify({ key }) });
    expect(complete.status).toBe(200);
    const publishedPath = `/api/public/assets/${kind}/${id}.${kind === 'avatar' ? 'webp' : 'png'}`;
    expect(await complete.json()).toMatchObject({ ok: true, data: { url: publishedPath } });
    expect(objects.has(candidate.url)).toBe(false);
    const served = await app.request(publishedPath, { headers });
    expect(served.status).toBe(302);
    const target = new URL(served.headers.get('location') ?? '');
    expect(target.searchParams.get('response-content-type')).toBe(kind === 'avatar' ? 'image/webp' : 'image/png');
    expect(target.searchParams.get('response-content-disposition')).toBe('inline');
    target.search = '';
    const published = objects.get(target.toString());
    expect(published).toBeDefined();
    objects.set(candidate.url, new TextEncoder().encode('<svg><script/></svg>'));
    expect(objects.get(target.toString())).toEqual(published);
    const replay = await app.request(completePath, { method: 'POST', headers, body: JSON.stringify({ key }) });
    expect(replay.status).toBe(400);
    expect(objects.has(candidate.url)).toBe(false);
    expect(objects.get(target.toString())).toEqual(published);
  });

  it('redirects legacy SVGs with attachment semantics and forbids generic SVG avatars', async () => {
    const app = scopedApp('none', { overrides: { secretResolver: { resolve: async () => ok(storageSecret) } } });
    const response = await app.request(`/api/public/assets/logo/${id}.svg`, { headers });
    expect(response.status).toBe(302);
    const signed = new URL(response.headers.get('location') ?? '');
    expect(signed.searchParams.get('response-content-type')).toBe('image/svg+xml');
    expect(signed.searchParams.get('response-content-disposition')).toBe('attachment');
    expect((await app.request(`/api/public/assets/avatar/${id}.svg`, { headers })).status).toBe(404);
  });
});

describe('import validation resource ceilings', () => {
  const headers = { host: 'acme.localhost:48730', 'x-api-key': 'import-key', 'content-type': 'application/json' };
  const limitedApp = (recordLimit = 50_000) => {
    const counts = new Map<string, number>();
    const claims: Array<{ period: string; cost: number }> = [];
    const rateLimits: AppDeps['apiKeyRateLimits'] = {
      claim: async (_tenantId, input) => {
        const cost = input.cost ?? 1;
        claims.push({ period: input.period, cost });
        const previous = counts.get(input.period) ?? 0;
        if (previous + cost > input.limit) return false;
        counts.set(input.period, previous + cost);
        return true;
      },
      release: async (_tenantId, input) => {
        counts.set(input.period, (counts.get(input.period) ?? 0) - (input.cost ?? 1));
      },
    };
    const { app } = importM2mApp({ overrides: { apiKeyRateLimits: rateLimits, importHourlyValidationRecordLimit: recordLimit } });
    const request = (count: number) => app.request(API_PATHS.m2mImportValidate, {
      method: 'POST', headers,
      body: JSON.stringify({ datasetVersion: 'together-import/v1', records: Array.from({ length: count }, () => null) }),
    });
    return { counts, claims, request };
  };

  it('charges invalid records, accepts 5,000 and refuses 5,001 before claiming budget', async () => {
    const h = limitedApp();
    for (const count of [1, 25, 5_000]) {
      const response = await h.request(count);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, data: { valid: false } });
      expect(h.claims.at(-1)).toEqual({ period: 'import-validate-records', cost: count });
    }
    const before = h.claims.length;
    expect((await h.request(5_001)).status).toBe(400);
    expect(h.claims).toHaveLength(before);
    expect(h.counts.get('hour')).toBe(3);
    expect(h.counts.get('import-validate-records')).toBe(5_026);
  });

  it('returns 429 with Retry-After after 50,000 records and restores the rejected request claim', async () => {
    const h = limitedApp();
    for (let batch = 0; batch < 10; batch += 1) expect((await h.request(5_000)).status).toBe(200);
    const response = await h.request(1);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('3600');
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'rate_limited', message: 'Import validation record limit exceeded' } });
    expect(h.counts.get('hour')).toBe(10);
    expect(h.counts.get('import-validate-records')).toBe(50_000);
  });

  it('retains the independent 30-request ceiling for small validations', async () => {
    const h = limitedApp();
    for (let request = 0; request < 30; request += 1) expect((await h.request(1)).status).toBe(200);
    const response = await h.request(1);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('3600');
    expect(h.counts.get('import-validate-records')).toBe(30);
    expect(h.claims.at(-1)).toEqual({ period: 'hour', cost: 1 });
  });

  it('uses the configured record budget without reducing the allowed envelope size', async () => {
    const h = limitedApp(10);
    expect((await h.request(10)).status).toBe(200);
    expect((await h.request(1)).status).toBe(429);
  });
});

describe('import creation timestamps over HTTP', () => {
  const headers = { host: 'acme.localhost:48730', 'x-api-key': 'import-key', 'content-type': 'application/json' };
  const now = '1998-08-14T10:00:00.000Z';
  describe.each([
    { kind: 'course', endpoint: API_PATHS.m2mImportCourses, record: { importKey: 'course', name: 'Course', description: '', imageUrl: null, moduleOrder: [] } },
    { kind: 'module', endpoint: API_PATHS.m2mImportModules, record: { importKey: 'module', title: 'Module', courseKeys: [], prefix: null, chapters: [] } },
    { kind: 'lesson', endpoint: API_PATHS.m2mImportLessons, record: { importKey: 'lesson', name: 'Lesson', isPreview: false, contents: [] } },
    { kind: 'product', endpoint: API_PATHS.m2mImportProducts, record: { importKey: 'product', type: 'physical', slug: 'product', title: 'Product', description: '', coverUrl: null, priceCents: 0, currency: 'USD', accessItems: [] } },
    { kind: 'member', endpoint: API_PATHS.m2mImportMembers, record: { importKey: 'member', email: 'user@example.test', displayName: 'Member' } },
    { kind: 'redirect', endpoint: API_PATHS.m2mImportRedirects, record: { importKey: 'redirect', fromPath: '/old', target: { kind: 'path', path: '/new' }, permanent: true } },
  ])('$kind timestamps', ({ kind, endpoint, record }) => {
    it.each([
      [undefined, true], ['1990-01-01T00:00:00.000Z', true], [now, true],
      ['1998-08-14T10:04:59.999Z', true], ['1998-08-14T10:05:00.000Z', true],
      ['1998-08-14T10:05:00.001Z', false], ['2098-08-14T10:00:00.000Z', false], ['invalid-date', false],
    ] as const)('applies the same createdAt rule to validate and write: %s', async (createdAt, valid) => {
      const { app, mutations, userMutations, redirectMutations } = importM2mApp({ scopes: ['import:content', 'import:users'], overrides: { clock: { nowIso: () => now } } });
      const payload = { ...record, ...(createdAt === undefined ? {} : { createdAt }) };
      const validated = await app.request(API_PATHS.m2mImportValidate, {
        method: 'POST', headers, body: JSON.stringify({ datasetVersion: 'together-import/v1', records: [{ kind, ...payload }] }),
      });
      expect(validated.status).toBe(200);
      expect(await validated.json()).toMatchObject({ ok: true, data: { valid } });
      const written = await app.request(endpoint, {
        method: 'POST', headers, body: JSON.stringify({ datasetVersion: 'together-import/v1', records: [payload] }),
      });
      expect(written.status).toBe(200);
      expect(await written.json()).toMatchObject({ ok: true, data: { summary: { failed: valid ? 0 : 1 } } });
      expect(mutations.length + userMutations.length + redirectMutations.length).toBe(valid ? 1 : 0);
    });
  });
});

const bundleVariantApp = () => {
  const h = simulatedBundleApp();
  const first = h.products[0];
  if (first === undefined) throw new Error('Missing bundle base');
  first.variantGroup = 'prints';
  const sibling: Product = { ...first, id: 'white', slug: 'white', title: 'White print', priceCents: 2100, variantLabel: 'White' };
  h.products.push(sibling);
  h.base.salesLinkManagement = { salesLinks: h.salesLinks, products: h.base.products, prices: h.base.prices, tenants: h.base.tenants, clock: h.base.clock, ids: h.base.ids };
  return { ...h, first, sibling, variantSelections: [{ productId: first.id, variantProductId: sibling.id }] };
};

it.each([undefined, 'BUNDLE'])('keeps the swapped first product through simulated fulfilment and coupon attribution: %s', async (couponCode) => {
  const h = bundleVariantApp();
  const response = await purchase(h.app, { host: 'acme.localhost' }, {
    productId: h.first.id, salesLinkSlug: h.link.slug, email: 'buyer@example.test', variantSelections: h.variantSelections,
    ...(couponCode === undefined ? {} : { couponCode }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { productId: 'white' } });
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ productId: 'white', salesLinkId: h.link.id, amountCents: couponCode === undefined ? 3180 : 2862,
    lines: [{ productId: 'white', name: 'White print', grossCents: 2100 }, { productId: 'digital' }] });
  expect(h.grants.map((grant) => grant.productId)).toEqual(['digital']);
  if (couponCode !== undefined) expect([...h.couponSessions.values()]).toMatchObject([{ productId: 'white', originalCents: 3180, finalCents: 2862 }]);
});

it('keeps the public offer, coupon preview and simulated variant order in the link currency', async () => {
  const h = bundleVariantApp();
  h.sibling.currency = 'EUR';
  const listPrices = h.base.prices.listActiveByProducts;
  h.base.prices.listActiveByProducts = async (tenantId, ids) => (await listPrices(tenantId, ids)).flatMap((price) => price.productId === h.sibling.id
    ? [price, { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 500 }] : [price]);
  const headers = { host: 'acme.localhost', 'content-type': 'application/json' };
  const input = { productId: h.first.id, salesLinkSlug: h.link.slug, email: 'buyer@example.test', couponCode: 'BUNDLE', variantSelections: h.variantSelections };
  const offer = await h.app.request('/api/public/sales-links/bundle?variant=print.white', { headers });
  expect(await offer.json()).toMatchObject({ ok: true, data: { currency: 'PLN', totalCents: 3180 } });
  const preview = await h.app.request(API_PATHS.couponCheckoutValidation, { method: 'POST', headers, body: JSON.stringify(input) });
  expect(await preview.json()).toMatchObject({ ok: true, data: { breakdown: { currency: 'PLN', originalCents: 3180, finalCents: 2862 } } });
  const simulated = await purchase(h.app, headers, input);
  expect(simulated.status).toBe(200);
  expect(h.orders).toMatchObject([{ currency: 'PLN', amountCents: 2862 }]);
  expect([...h.snapshots.values()]).toMatchObject([{ currency: 'PLN', lines: [{ productId: 'white', grossCents: 2100 }, { productId: 'digital' }] }]);
});

it('uses selected prices for coupon previews and rejects a coupon scoped to the saved bundle', async () => {
  const h = bundleVariantApp();
  const request = () => h.app.request(API_PATHS.couponCheckoutValidation, {
    method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ productId: h.first.id, salesLinkSlug: h.link.slug, email: 'buyer@example.test', couponCode: 'BUNDLE', variantSelections: h.variantSelections }),
  });
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { breakdown: { originalCents: 3180, finalCents: 2862 } } });
  const coupons = h.base.coupons;
  const coupon = await coupons?.findByCode(acme.id, 'BUNDLE');
  if (coupon == null || coupons === undefined) throw new Error('Missing coupon fixture');
  coupons.findByCode = async () => ({ ...coupon, scope: { kind: 'products', productIds: h.link.productIds } });
  expect(await (await request()).json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Coupon cannot be applied' } });
});

it.each(['base', 'group', 'no-group', 'unpublished', 'tenant', 'membership', 'type', 'delivery', 'repeated', 'duplicate', 'no-link'])('rejects invalid variant %s on every public purchase boundary before stock or snapshots', async (reason) => {
  const h = bundleVariantApp();
  if (reason === 'base') h.variantSelections[0] = { productId: 'foreign', variantProductId: 'white' };
  if (reason === 'group') h.sibling.variantGroup = 'other';
  if (reason === 'no-group') h.sibling.variantGroup = null;
  if (reason === 'unpublished') h.sibling.published = false;
  if (reason === 'tenant') h.sibling.tenantId = 'foreign';
  if (reason === 'membership') h.sibling.type = 'membership';
  if (reason === 'type') h.sibling.type = 'course';
  if (reason === 'delivery') h.sibling.deliveryMethod = 'shipping';
  if (reason === 'repeated') h.variantSelections.push(...h.variantSelections);
  if (reason === 'duplicate') h.link.productIds = [h.first.id, h.sibling.id];
  const stock = createStockRepositoryFake();
  const reserve = vi.spyOn(stock.repository, 'reserve');
  const readStock = vi.spyOn(stock.repository, 'listByProducts');
  h.base.stock = stock.repository;
  const find = vi.spyOn(h.base.products, 'findById');
  for (const endpoint of [API_PATHS.checkoutSession, API_PATHS.devSimulatePurchase, API_PATHS.couponCheckoutValidation]) {
    const response = await h.app.request(endpoint, {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ productId: h.first.id, ...(reason === 'no-link' ? {} : { salesLinkSlug: h.link.slug }),
        email: 'buyer@example.test', couponCode: 'BUNDLE', variantSelections: h.variantSelections, tenantId: 'foreign' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid sales link selection' } });
  }
  expect(find.mock.calls.every(([tenantId]) => tenantId === acme.id)).toBe(true);
  expect(readStock).not.toHaveBeenCalled();
  expect(reserve).not.toHaveBeenCalled();
  expect(h.snapshots.size).toBe(0);
  expect(h.orders).toHaveLength(0);
});

it('serves lenient selected offers through the public contract with the host-resolved tenant', async () => {
  const h = bundleVariantApp();
  const response = await h.app.request('/api/public/sales-links/bundle?variant=print.white&variant=unknown.foreign&tenantId=foreign', { headers: { host: 'acme.localhost' } });
  expect(response.status).toBe(200);
  const body = envelopeSchema(salesLinkContracts.getPublicSalesLink.output).parse(await response.json());
  expect(body).toMatchObject({ ok: true, data: { totalCents: 3180, lines: [{ productId: 'white', baseProductId: 'print' }, { productId: 'digital' }] } });
});

it.each([false, true])('routes a variant offer to Together even when its saved first line is sold out: %s', async (soldOut) => {
  const h = await directSalesLinkApp();
  const first = h.products[0];
  if (first === undefined) throw new Error('Missing base fixture');
  first.variantGroup = 'prints';
  h.products.push({ ...first, id: 'white', slug: 'white', title: 'White print' });
  const stock = createStockRepositoryFake();
  stock.track(acme.id, first.id, soldOut ? 0 : 2);
  stock.track(acme.id, 'white', 2);
  if (h.base.salesLinkManagement === undefined) throw new Error('Missing sales link fixture');
  h.base.salesLinkManagement.stock = stock.repository;
  const query = 'utm_source=newsletter&variant=print.white';
  const response = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost' } });
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/offer/bundle?${query}&checkout=together`);
  const crawler = await h.app.request(`/offer/bundle?${query}`, { headers: { host: 'acme.localhost', 'user-agent': 'facebookexternalhit' } });
  expect(crawler.status).toBe(200);
  expect(crawler.headers.get('location')).toBeNull();
  expect(h.create).not.toHaveBeenCalled();
});

describe('checkout personalisation through the public routes', () => {
  const setting = { label: 'Add an engraving', description: '', inputLabel: 'Engraving text', maxLength: 20, condition: 'I understand a personalised item is made to my order.' };
  const personalizedApp = () => {
    const h = simulatedBundleApp();
    const print = h.products[0];
    if (print === undefined) throw new Error('Missing test product');
    print.personalization = setting;
    const captures = vi.spyOn(h.base.checkoutConsentCaptures, 'create');
    return { ...h, captures };
  };
  const checkout = (app: ReturnType<typeof buildApp>, body: Record<string, unknown>) => app.request(API_PATHS.checkoutSession, {
    method: 'POST', headers: { 'content-type': 'application/json', host: 'acme.localhost' }, body: JSON.stringify(body),
  });

  it.each([
    ['a product without a setting', [{ productId: 'digital', text: 'Hi', conditionAccepted: true }]],
    ['an unaccepted condition', [{ productId: 'print', text: 'Hi', conditionAccepted: false }]],
    ['an overlong text', [{ productId: 'print', text: 'x'.repeat(21), conditionAccepted: true }]],
  ])('refuses %s with 400 before capturing consent or a snapshot', async (_case, personalizations) => {
    const h = personalizedApp();
    const response = await checkout(h.app, { productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', termsAccepted: true, personalizations });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.captures).not.toHaveBeenCalled();
    expect(h.snapshots.size).toBe(0);
  });

  it('refuses a cart request that carries personalisations', async () => {
    const h = personalizedApp();
    const response = await checkout(h.app, { lines: [{ productId: 'print', quantity: 1 }], email: 'buyer@example.test', termsAccepted: true, personalizations: [{ productId: 'print', text: 'Hi', conditionAccepted: true }] });
    expect(response.status).toBe(400);
    expect(h.captures).not.toHaveBeenCalled();
  });

  it('records the personalisation on the order of a free checkout', async () => {
    const h = await directSalesLinkApp();
    for (const item of h.products) item.priceCents = 0;
    const print = h.products[0];
    if (print === undefined) throw new Error('Missing test product');
    print.personalization = { ...setting, condition: null };
    const response = await checkout(h.app, {
      productId: 'print', salesLinkSlug: 'bundle', email: 'buyer@example.test', termsAccepted: true,
      personalizations: [{ productId: 'print', text: 'For Alex', conditionAccepted: false }],
    });
    expect(await response.json()).toMatchObject({ ok: true, data: { free: true } });
    expect(h.orders[0]?.lines?.[0]).toMatchObject({ productId: 'print', personalization: { text: 'For Alex', condition: null, conditionAcceptedAt: null } });
    expect(h.create).not.toHaveBeenCalled();
  });

  it('records the personalisation on the order of a simulated purchase', async () => {
    const h = personalizedApp();
    const response = await purchase(h.app, { host: 'acme.localhost' }, {
      productId: 'print', salesLinkId: 'bundle-link', email: 'buyer@example.test',
      personalizations: [{ productId: 'print', text: ' For Alex ', conditionAccepted: true }],
    });
    expect(response.status).toBe(200);
    expect(h.orders[0]?.lines?.[0]).toMatchObject({ productId: 'print', personalization: { ...setting, text: 'For Alex', requestedAt: h.base.clock.nowIso(), conditionAcceptedAt: h.base.clock.nowIso() } });
    expect(h.orders[0]?.lines?.[1]).not.toHaveProperty('personalization');
  });
});

describe('saved list layout routes', () => {
  const headers = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json', [LIST_LAYOUT_EXPECTED_USER_HEADER]: 'user-1' };
  const path = API_PATHS.getListLayout.replace(':listId', 'orders');
  const layout = { version: 1, columns: [{ field: 'createdAt', visible: true, width: 180 }], sort: null, filters: { billing: 'requested' } };
  const storeApp = (scope: 'member' | 'staff') => {
    const rows = new Map<string, unknown>();
    const listLayouts: AppDeps['listLayouts'] = {
      get: async (tenantId, userId, listId) => {
        const stored = rows.get(`${tenantId}|${userId}|${listId}`);
        return stored === undefined ? null : listLayoutSchema.parse(stored);
      },
      put: async (tenantId, userId, listId, value) => { rows.set(`${tenantId}|${userId}|${listId}`, value); },
      delete: async (tenantId, userId, listId) => { rows.delete(`${tenantId}|${userId}|${listId}`); },
    };
    return { app: scopedApp(scope, { overrides: { listLayouts } }), rows };
  };

  it('saves, reads and resets the signed-in staff user\'s layout in this workspace', async () => {
    const { app, rows } = storeApp('staff');
    expect(await (await app.request(path, { headers })).json()).toEqual({ ok: true, data: { layout: null } });
    const saved = await app.request(path, { method: 'PUT', headers, body: JSON.stringify({ layout }) });
    expect(saved.status).toBe(200);
    expect([...rows.keys()]).toHaveLength(1);
    expect([...rows.keys()]).toEqual([`${acme.id}|user-1|orders`]);
    expect(await (await app.request(path, { headers })).json()).toEqual({ ok: true, data: { layout } });
    expect((await app.request(path, { method: 'DELETE', headers })).status).toBe(200);
    expect(rows.size).toBe(0);
  });

  it('rejects every operation when the expected account does not match the signed-in user', async () => {
    const { app, rows } = storeApp('staff');
    const body = JSON.stringify({ layout });
    expect((await app.request(path, { method: 'PUT', headers, body })).status).toBe(200);
    const attemptedHeaders = { ...headers, [LIST_LAYOUT_EXPECTED_USER_HEADER]: 'user-2' };
    const requests = [
      { method: 'GET', headers: attemptedHeaders },
      { method: 'PUT', headers: attemptedHeaders, body: JSON.stringify({ layout: { ...layout, filters: {} } }) },
      { method: 'DELETE', headers: attemptedHeaders },
    ];
    for (const request of requests) {
      const response = await app.request(path, request);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect([...rows.entries()]).toEqual([[`${acme.id}|user-1|orders`, layout]]);
  });

  it('refuses a member, an unknown list and a malformed layout', async () => {
    const member = storeApp('member');
    expect((await member.app.request(path, { headers })).status).toBe(403);
    expect((await member.app.request(path, { method: 'PUT', headers, body: JSON.stringify({ layout }) })).status).toBe(403);
    const staff = storeApp('staff');
    expect((await staff.app.request(API_PATHS.getListLayout.replace(':listId', 'members'), { headers })).status).toBe(400);
    expect((await staff.app.request(path, { method: 'PUT', headers, body: JSON.stringify({ layout: { ...layout, version: 2 } }) })).status).toBe(400);
    expect((await staff.app.request(path, { method: 'PUT', headers: { ...headers, 'content-type': 'text/plain' }, body: JSON.stringify({ layout }) })).status).toBe(400);
    expect(member.rows.size + staff.rows.size).toBe(0);
  });
});


it('prevents caching ShipX webhook responses even when the integration is unavailable', async () => {
  const app = buildApp(deps({}));
  for (const route of [API_ROUTES.shipxWebhookProbe, API_ROUTES.shipxWebhookReceiver]) {
    const response = await app.request(route.path.replace(':capability', 'a'.repeat(64)), { method: route.method });
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  }
});

it('redacts exceptions from carrier order and webhook settings routes in exported spans', async () => {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const marker = 'fixture-sender-phone';
  const fail = async () => { throw new Error(`Failed query params: ${marker}`); };
  const base = deps({ getAuthenticatedUser: fail });
  const app = buildApp({ ...base, shopManagementKeys: { ...base.shopManagementKeys, findByHash: fail } });
  provider.register();
  try {
    const browserHeaders = { cookie: 'session=fixture', origin: 'http://acme.localhost:48730' };
    const cases = [
      { route: API_ROUTES.furgonetkaQuote, headers: browserHeaders, carrier: 'Furgonetka' },
      { route: SHOP_ORDER_ROUTES.furgonetkaQuote, headers: { 'x-api-key': 'fixture-shop-api-key' }, carrier: 'Furgonetka' },
      { route: API_ROUTES.shipxWebhookRotate, headers: browserHeaders, carrier: 'ShipX' },
    ];
    for (const { route, headers, carrier } of cases) {
      exporter.reset();
      const requestHeaders = new Headers({ host: 'acme.localhost:48730', 'content-type': 'application/json' });
      for (const [key, value] of Object.entries(headers)) if (value !== undefined) requestHeaders.set(key, value);
      const response = await app.request(route.path.replace(':orderId', 'test-order'), { method: 'POST', headers: requestHeaders, body: '{}' });
      expect(response.status).toBe(500);
      await provider.forceFlush();
      const errors = exporter.getFinishedSpans().flatMap((span) => span.events).filter((event) => event.name === 'exception');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.attributes).toMatchObject({ 'exception.message': `${carrier} request failed` });
      expect(JSON.stringify(errors)).not.toContain(marker);
    }
  } finally {
    await provider.shutdown();
    context.disable();
    trace.disable();
  }
});

describe('buyer-facing payment provider failures', () => {
  const providerReason = 'Stripe rejected the checkout request: provider-detail-7f3a';
  const buyerError = {
    code: 'integration_unavailable',
    message: 'The payment could not be started; try again later',
    details: { paymentRefusal: 'checkout_payment_unavailable' },
  };
  const cartProductId = '00000000-0000-4000-8000-000000000001';
  const startCheckout = (h: Awaited<ReturnType<typeof directSalesLinkApp>>, body: Record<string, unknown>) =>
    h.app.request(API_PATHS.checkoutSession, {
      method: 'POST',
      headers: { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'buyer@example.test', termsAccepted: true, ...body }),
    });
  const expectBuyerAnswer = async (response: Response) => {
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).not.toContain('provider-detail-7f3a');
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: buyerError });
  };

  it.each([
    ['single product', { productId: 'digital' }],
    ['sales link', { productId: 'print', salesLinkSlug: 'bundle' }],
    ['cart', { lines: [{ productId: cartProductId, quantity: 1 }] }],
  ])('answers a failed %s checkout with the fixed buyer message and logs the provider reason', async (_case, selection) => {
    const h = await directSalesLinkApp();
    h.products.push({ ...product({ id: cartProductId, tenantId: acme.id, title: 'Cart download', published: true }), type: 'digital_download', priceCents: 1080, vatRate: 8 });
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(validation(providerReason)));
    await expectBuyerAnswer(await startCheckout(h, selection));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[checkout] Payment provider failed the checkout session tenant=${acme.id} code=validation: ${providerReason}`));
  });

  it('answers a failed coupon promotion on checkout with the fixed buyer message and logs the provider reason', async () => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.base.payment.ensureCouponPromotion = async () => err(validation('Stripe rejected the coupon request: provider-detail-7f3a'));
    await expectBuyerAnswer(await startCheckout(h, { productId: 'print', salesLinkSlug: 'bundle', couponCode: 'BUNDLE' }));
    expect(h.create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[checkout] Payment provider failed the coupon promotion tenant=${acme.id} code=validation: Stripe rejected the coupon request: provider-detail-7f3a`));
  });

  it.each([
    ['script', 'application/json', JSON.stringify({})],
    ['form', 'application/x-www-form-urlencoded', ''],
  ])('answers a failed %s direct checkout with the fixed buyer message and logs the provider reason', async (_case, contentType, body) => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(validation(providerReason)));
    await expectBuyerAnswer(await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': contentType }, body,
    }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[checkout] Payment provider failed the checkout session tenant=${acme.id} code=validation: ${providerReason}`));
  });

  it('answers a failed coupon promotion on a direct checkout with the fixed buyer message and logs the provider reason', async () => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.base.payment.ensureCouponPromotion = async () => err(validation('Stripe rejected the coupon request: provider-detail-7f3a'));
    await expectBuyerAnswer(await h.app.request('/api/public/sales-links/bundle/checkout', {
      method: 'POST', headers: { host: 'acme.localhost', 'content-type': 'application/json' }, body: JSON.stringify({ couponCode: 'BUNDLE' }),
    }));
    expect(h.create).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[checkout] Payment provider failed the coupon promotion tenant=${acme.id} code=validation: Stripe rejected the coupon request: provider-detail-7f3a`));
  });

  it('keeps the credentials out of the logged provider reason', async () => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(validation('Stripe rejected the checkout request: rk_live_abcdefghijklmnop')));
    await expectBuyerAnswer(await startCheckout(h, { productId: 'digital' }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Stripe rejected the checkout request: [credential]'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('rk_live_abcdefghijklmnop'));
  });

  it('keeps the logged provider reason on one line', async () => {
    const h = await directSalesLinkApp();
    const warn = vi.spyOn(h.base.logger, 'warn');
    h.create.mockResolvedValueOnce(err(validation('Stripe rejected the checkout request:\r\ncode=forged\u2028tenant=forged')));
    await expectBuyerAnswer(await startCheckout(h, { productId: 'digital' }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Stripe rejected the checkout request: code=forged tenant=forged'));
    expect(warn.mock.calls.map(([line]) => line).join('|')).not.toMatch(/[\r\n\u2028]/u);
  });
});

it.each([API_PATHS.orderNoteAdd.replace(':orderId', 'order-1'), API_PATHS.contactNoteAdd.replace(':contactId', 'contact-1')])('requires same-origin for browser note writes at %s', async (path) => {
  const addNote = vi.fn(async () => err(notFound()));
  const app = scopedApp('owner', { overrides: { buyerConversations: { addNote } } });
  const origin = 'http://acme.localhost:48730';
  const post = (requestOrigin: string) => app.request(origin + path, {
    method: 'POST', headers: { host: 'acme.localhost:48730', origin: requestOrigin, cookie: 'session=staff', 'content-type': 'application/json' },
    body: JSON.stringify({ ownerRevision: 'a'.repeat(64), body: 'Note' }),
  });
  expect((await post('https://other.example.test')).status).toBe(403);
  expect(addNote).not.toHaveBeenCalled();
  expect((await post(origin)).status).toBe(404);
  expect(addNote).toHaveBeenCalledTimes(1);
});

describe('test purchase started in Studio on a separate Checkout host', () => {
  const studioHeaders = { host: 'acme.localhost:48730', origin: 'http://acme.localhost:48730', 'content-type': 'application/json', cookie: 'session=staff' };
  const payHeaders = { host: 'pay.example.net', origin: 'https://pay.example.net', 'content-type': 'application/json' };
  const surface = {
    domains: [
      tenantDomainFixture({ id: 'd-main', tenantId: acme.id, domain: 'example.net', verified: true }),
      tenantDomainFixture({ id: 'd-pay', tenantId: acme.id, domain: 'pay.example.net', verified: true }),
    ],
    surfaceAssignments: [
      { tenantId: acme.id, role: 'main' as const, domainId: 'd-main' },
      { tenantId: acme.id, role: 'checkout' as const, domainId: 'd-pay' },
    ],
  };
  const crypto: AppDeps['secretCrypto'] = {
    encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
    decrypt: (value) => ok(value.ciphertext),
  };
  const staffGrant: Membership = { tenant: acme, staffRole: 'admin', source: 'direct' };

  const setup = (input: { staffGrant?: boolean; products?: Product[]; cartPrices?: ProductPrice[] } = {}) => {
    const tokens = createCheckoutTestTokenFake();
    const base = deps({ ...surface, checkoutTestTokens: tokens, ...(input.products === undefined ? {} : { products: input.products }) });
    const createSession = vi.fn(base.payment.createCheckoutSession);
    const captureConsent = vi.fn(base.checkoutConsentCaptures.create);
    const createMember = vi.fn(base.members.create);
    const reserveStock = vi.fn(base.stock.reserve);
    const shared: Partial<AppDeps> = {
      secretCrypto: crypto,
      checkoutConsentCaptures: { ...base.checkoutConsentCaptures, create: captureConsent },
      members: { ...base.members, create: createMember },
      stock: { ...base.stock, reserve: reserveStock },
      ...(input.cartPrices === undefined ? {} : {
        prices: { ...base.prices, listActiveByProducts: async () => input.cartPrices ?? [] },
        checkoutSnapshots: {
          create: async () => undefined, attachProviderSession: async () => undefined, markProviderPending: async () => undefined,
          findById: async () => null, findByProviderSession: async () => null,
        },
      }),
      tenantSecrets: { ...base.tenantSecrets, findByKey: async (_tenantId, key) => ({
        id: key, tenantId: acme.id, key, ciphertext: key.startsWith('stripe.test') ? 'rk_test_slot' : 'rk_live_slot', iv: 'iv', authTag: 'tag',
        maskedPreview: 'masked', updatedAt: '2026-09-12T12:00:00.000Z',
      }) },
      payment: { ...base.payment, createCheckoutSession: createSession },
    };
    const studio = scopedApp('staff', { overrides: { ...shared, tenantDomains: base.tenantDomains, surfaceAssignments: base.surfaceAssignments, surfaceOrigins: base.surfaceOrigins, checkoutTestTokens: base.checkoutTestTokens, checkoutTestTokenCodec: base.checkoutTestTokenCodec } });
    const checkout = buildApp({
      ...base,
      ...shared,
      authPort: { ...base.authPort, getAuthenticatedUser: async () => null },
      tenantAccess: { ...base.tenantAccess, findStaffGrant: async (userId, scope) =>
        input.staffGrant !== false && userId === 'user-1' && 'tenantId' in scope && scope.tenantId === acme.id ? staffGrant : null },
    });
    const mint = async () => {
      const response = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: studioHeaders, body: JSON.stringify({ productId: 'acme-published' }) });
      const body: unknown = await response.json();
      const parsed = z.object({ data: z.object({ url: z.string(), expiresAt: z.string() }) }).parse(body);
      return { response, ...parsed.data, token: new URLSearchParams(new URL(parsed.data.url).hash.slice(1)).get('test_purchase_token') ?? '' };
    };
    const redeem = (token: unknown, headers: Record<string, string> = payHeaders) =>
      checkout.request(API_PATHS.checkoutTestTokenRedeem, { method: 'POST', headers, body: JSON.stringify({ token }) });
    const markerOf = (response: Response) => response.headers.getSetCookie().find((cookie) => cookie.startsWith('together_checkout_test='))?.split(';')[0];
    return { studio, checkout, tokens, createSession, captureConsent, createMember, reserveStock, mint, redeem, markerOf };
  };

  it('mints only on an account host and sends the Checkout host a token in the URL fragment', async () => {
    const { studio, mint, tokens } = setup();
    const minted = await mint();
    expect(minted.response.status).toBe(200);
    expect(minted.response.headers.get('cache-control')).toBe('no-store');
    expect(new URL(minted.url).origin).toBe('https://pay.example.net');
    expect(new URL(minted.url).search).toBe('');
    expect(tokens.rows()).toEqual([expect.objectContaining({ checkoutHost: 'pay.example.net', userId: 'user-1', email: 'user@acme.test' })]);
    const onPay = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: { ...studioHeaders, host: 'pay.example.net', origin: 'https://pay.example.net' }, body: JSON.stringify({ productId: 'acme-published' }) });
    expect(onPay.status).toBe(404);
    const crossOrigin = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: { ...studioHeaders, origin: 'https://another.example.test' }, body: JSON.stringify({ productId: 'acme-published' }) });
    expect(crossOrigin.status).toBe(403);
  });

  it('refuses a mint whose Origin is a sibling subdomain of another workspace', async () => {
    const { studio, tokens } = setup();
    const response = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: { ...studioHeaders, origin: 'http://globex.localhost:48730' }, body: JSON.stringify({ productId: 'acme-published' }) });
    expect(response.status).toBe(403);
    expect(tokens.rows()).toEqual([]);
  });

  it('refuses a mint whose Origin is another verified domain of the same workspace with the guard refusal and stores no token', async () => {
    const { studio, tokens, mint } = setup();
    const mintFrom = (origin: string) => studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: { ...studioHeaders, origin }, body: JSON.stringify({ productId: 'acme-published' }) });
    const guardRefusal = await mintFrom('http://globex.localhost:48730');
    const answers = [guardRefusal, await mintFrom('https://example.net'), await mintFrom('https://pay.example.net')];
    const bodies = await Promise.all(answers.map(async (response) => ({ status: response.status, body: await response.text() })));
    expect(bodies[0]?.status).toBe(403);
    expect(new Set(bodies.map((entry) => JSON.stringify(entry))).size).toBe(1);
    expect(tokens.rows()).toEqual([]);
    expect((await mint()).response.status).toBe(200);
    expect(tokens.rows()).toHaveLength(1);
  });

  it('mints for a verified bearer session without a cookie or Origin and refuses it with a foreign Origin', async () => {
    const { studio, tokens } = setup();
    const bearerHeaders = { host: studioHeaders.host, 'content-type': 'application/json', authorization: 'Bearer cli-session' };
    const withoutOrigin = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: bearerHeaders, body: JSON.stringify({ productId: 'acme-published' }) });
    const foreignOrigin = await studio.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: { ...bearerHeaders, origin: 'https://another.example.test' }, body: JSON.stringify({ productId: 'acme-published' }) });
    expect([withoutOrigin.status, foreignOrigin.status]).toEqual([200, 403]);
    expect(await foreignOrigin.json()).toEqual({ ok: false, error: { code: 'forbidden', message: 'Request origin is not allowed' } });
    expect(tokens.rows()).toEqual([expect.objectContaining({ userId: 'user-1' })]);
  });

  it('refuses minting to a member without a staff role', async () => {
    const response = await scopedApp('member').request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: studioHeaders, body: JSON.stringify({ productId: 'acme-published' }) });
    expect(response.status).toBe(403);
  });

  it('exchanges the token once for a host-only marker that runs that workspace checkout in test mode for the minter', async () => {
    const { checkout, mint, redeem, markerOf, createSession } = setup();
    const { token } = await mint();
    const live = await checkout.request(API_PATHS.publicPaymentConfig, { headers: payHeaders });
    expect(await live.json()).toMatchObject({ data: { canTest: false, testEnabled: false, testBuyerEmail: null } });

    const redeemed = await redeem(token);
    expect(redeemed.status).toBe(200);
    expect(await redeemed.json()).toEqual({ ok: true, data: { enabled: true, expiresAt: expect.any(String) } });
    const setCookie = redeemed.headers.getSetCookie();
    expect(setCookie).toHaveLength(1);
    expect(setCookie[0]).toMatch(/HttpOnly/u);
    expect(setCookie[0]).toMatch(/SameSite=Strict/u);
    expect(setCookie[0]).toMatch(/Path=\//u);
    expect(setCookie[0]).not.toMatch(/Domain=/iu);
    expect(setCookie[0]).not.toContain(token);
    const marker = markerOf(redeemed);
    if (marker === undefined) throw new Error('Missing test-mode marker');

    const config = await checkout.request(API_PATHS.publicPaymentConfig, { headers: { ...payHeaders, cookie: marker } });
    expect(await config.json()).toMatchObject({ data: { canTest: false, testEnabled: true, testConfigured: true, testBuyerEmail: 'user@acme.test' } });
    const session = await checkout.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...payHeaders, cookie: marker },
      body: JSON.stringify({ productId: 'acme-published', email: 'someone@example.test', termsAccepted: true, expectedMode: 'test' }) });
    expect(session.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ mode: 'test', customerEmail: 'user@acme.test' }));
    expect(session.headers.getSetCookie()).toEqual([expect.stringMatching(/^together_checkout_test=; .*Max-Age=0/u)]);

    const again = await redeem(token);
    expect(again.status).toBe(404);
    expect(again.headers.get('set-cookie')).toBeNull();
  });

  it('answers an expired, used, unknown, other-workspace or cross-origin token with one indistinguishable refusal', async () => {
    const { mint, redeem, checkout } = setup();
    const used = (await mint()).token;
    await redeem(used);
    const fresh = (await mint()).token;
    const answers = [
      await redeem(used),
      await redeem(`ctt_${'z'.repeat(43)}`),
      await redeem('not-a-token'),
      await redeem(fresh, { ...payHeaders, host: 'globex.localhost:48730', origin: 'http://globex.localhost:48730' }),
      await redeem(fresh, { ...payHeaders, origin: 'https://another.example.test' }),
      await redeem(fresh, { host: payHeaders.host, 'content-type': 'application/json' }),
    ];
    const bodies = await Promise.all(answers.map(async (response) => ({ status: response.status, body: await response.text(), cookie: response.headers.get('set-cookie') })));
    expect(new Set(bodies.map((entry) => JSON.stringify(entry)))).toEqual(new Set([JSON.stringify({ status: 404, body: JSON.stringify({ ok: false, error: { code: 'not_found', message: CHECKOUT_TEST_TOKEN_REFUSAL } }), cookie: null })]));
    expect((await redeem(fresh)).status).toBe(200);
    expect((await checkout.request(API_PATHS.checkoutTestTokenRedeem, { method: 'POST', headers: payHeaders, body: '{"token":"x","mode":"test"}' })).status).toBe(404);
  });

  it('keeps a live purchase live whatever token the checkout body carries', async () => {
    const { checkout, mint, createSession } = setup();
    const { token } = await mint();
    const response = await checkout.request(API_PATHS.checkoutSession, { method: 'POST', headers: payHeaders,
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@example.test', termsAccepted: true, token, testPurchaseToken: token }) });
    expect(response.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live', customerEmail: 'buyer@example.test' }));
    expect((await checkout.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...payHeaders, cookie: `together_checkout_test=${token}` },
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@example.test', termsAccepted: true, expectedMode: 'test' }) })).status).toBe(400);
  });

  it('runs the payment configuration live on a custom domain that serves Studio but not Checkout, whatever marker it carries', async () => {
    const { checkout } = setup();
    const markerFor = (host: string) => `together_checkout_test=${encodeURIComponent(JSON.stringify(crypto.encrypt(JSON.stringify({
      purpose: 'checkout-test-marker', tenantId: acme.id, host, userId: 'user-1', email: 'user@acme.test', expiresAt: Date.parse('2999-01-01T00:00:00.000Z'),
    }))))}`;
    const configOn = async (host: string) => (await checkout.request(API_PATHS.publicPaymentConfig, { headers: { host, cookie: markerFor(host) } })).json();
    expect(await configOn('pay.example.net')).toMatchObject({ data: { testEnabled: true, testBuyerEmail: 'user@acme.test' } });
    expect(await configOn('example.net')).toMatchObject({ data: { testEnabled: false, testBuyerEmail: null } });
  });

  it.each([
    ['test', 'live', false],
    ['live', 'test', true],
  ] as const)('writes nothing when the page shows %s mode and the server resolves %s mode', async (expectedMode, _resolved, marked) => {
    const h = setup();
    const marker = marked ? h.markerOf(await h.redeem((await h.mint()).token)) : undefined;
    const calledBefore = h.createMember.mock.calls.length;
    const response = await h.checkout.request(API_PATHS.checkoutSession, { method: 'POST',
      headers: marker === undefined ? payHeaders : { ...payHeaders, cookie: marker },
      body: JSON.stringify({ productId: 'acme-published', email: 'buyer@example.test', termsAccepted: true, expectedMode }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: CHECKOUT_MODE_CHANGED_MESSAGE } });
    expect(h.captureConsent).not.toHaveBeenCalled();
    expect(h.createMember).toHaveBeenCalledTimes(calledBefore);
    expect(h.reserveStock).not.toHaveBeenCalled();
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('opens no live cart session after a test payment page when the cart still names test mode', async () => {
    const cartProductId = '00000000-0000-4000-8000-000000000001';
    const h = setup({
      products: [
        product({ id: 'acme-published', tenantId: acme.id, title: 'Acme Published', published: true }),
        { ...product({ id: cartProductId, tenantId: acme.id, title: 'Cart download', published: true }), type: 'digital_download', priceCents: 1080, vatRate: 8 },
      ],
      cartPrices: [{
        id: 'cart-price', tenantId: acme.id, productId: cartProductId, kind: 'one_time', interval: null, active: true, amountCents: 1080, currency: 'PLN',
        createdAt: '2026-09-12T12:00:00.000Z',
      }],
    });
    const marker = h.markerOf(await h.redeem((await h.mint()).token));
    if (marker === undefined) throw new Error('Missing test-mode marker');
    const pay = (cookie: Record<string, string>) => h.checkout.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...payHeaders, ...cookie },
      body: JSON.stringify({ lines: [{ productId: cartProductId, quantity: 1 }], email: 'buyer@example.test', termsAccepted: true, expectedMode: 'test' }) });
    const testPayment = await pay({ cookie: marker });
    expect(testPayment.status).toBe(200);
    expect(testPayment.headers.getSetCookie()).toEqual([expect.stringMatching(/^together_checkout_test=; .*Max-Age=0/u)]);

    const afterReturn = await pay({});
    expect(afterReturn.status).toBe(400);
    expect(await afterReturn.json()).toEqual({ ok: false, error: { code: 'validation', message: CHECKOUT_MODE_CHANGED_MESSAGE } });
    expect(h.createSession.mock.calls).toEqual([[expect.objectContaining({ mode: 'test' })]]);
  });

  it('drops test mode once the minter loses the staff role', async () => {
    const minter = setup();
    const { token } = await minter.mint();
    const marker = minter.markerOf(await minter.redeem(token));
    if (marker === undefined) throw new Error('Missing test-mode marker');
    const demoted = setup({ staffGrant: false });
    const config = await demoted.checkout.request(API_PATHS.publicPaymentConfig, { headers: { ...payHeaders, cookie: marker } });
    expect(await config.json()).toMatchObject({ data: { testEnabled: false, testBuyerEmail: null } });
  });

  it('keeps the same-host staff switch working without a token', async () => {
    const app = scopedApp('staff', { overrides: { secretCrypto: crypto } });
    const enabled = await app.request(API_PATHS.stripeTestSession, { method: 'POST', headers: studioHeaders, body: JSON.stringify({ enabled: true }) });
    const cookie = enabled.headers.get('set-cookie')?.split(';')[0];
    if (cookie === undefined) throw new Error('Missing test session cookie');
    const config = await app.request(API_PATHS.publicPaymentConfig, { headers: { ...studioHeaders, cookie } });
    expect(await config.json()).toMatchObject({ data: { canTest: true, testEnabled: true, testBuyerEmail: null } });
  });

  it('refuses to mint where the Checkout host is the Studio host and stores no token', async () => {
    const tokens = createCheckoutTestTokenFake();
    const app = scopedApp('staff', { overrides: { checkoutTestTokens: tokens.repository, checkoutTestTokenCodec: tokens.codec } });
    const response = await app.request(API_PATHS.checkoutTestTokenMint, { method: 'POST', headers: studioHeaders, body: JSON.stringify({ productId: 'acme-published' }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: CHECKOUT_TEST_TOKEN_SHARED_HOST } });
    expect(tokens.rows()).toEqual([]);
  });

  const sharedHostStates = async (studio: ReturnType<typeof setup>['studio']) => {
    const enabled = await studio.request(API_PATHS.stripeTestSession, { method: 'POST', headers: studioHeaders, body: JSON.stringify({ enabled: true }) });
    const staffCookie = enabled.headers.get('set-cookie')?.split(';')[0];
    if (staffCookie === undefined) throw new Error('Missing test session cookie');
    const encrypted = crypto.encrypt(JSON.stringify({
      purpose: 'checkout-test-marker', tenantId: acme.id, host: 'acme.localhost', userId: 'user-1', email: 'user@acme.test', expiresAt: Date.parse('2100-01-01T00:00:00.000Z'),
    }));
    const marker = `together_checkout_test=${encodeURIComponent(JSON.stringify(encrypted))}`;
    const configWith = async (cookie: string) =>
      z.object({ data: z.object({ testEnabled: z.boolean() }) }).parse(await (await studio.request(API_PATHS.publicPaymentConfig, { headers: { ...studioHeaders, cookie } })).json()).data.testEnabled;
    return { staffCookie, marker, configWith };
  };

  it('clears a marker on the same host when the staff switch selects live', async () => {
    const { studio } = setup();
    const { staffCookie, marker, configWith } = await sharedHostStates(studio);
    expect([await configWith(`${staffCookie}; ${marker}`), await configWith(marker)]).toEqual([true, true]);
    const disabled = await studio.request(API_PATHS.stripeTestSession, { method: 'POST', headers: { ...studioHeaders, cookie: `session=staff; ${staffCookie}; ${marker}` }, body: JSON.stringify({ enabled: false }) });
    expect(disabled.status).toBe(200);
    const cleared = disabled.headers.getSetCookie();
    expect(cleared).toEqual(expect.arrayContaining([expect.stringMatching(/^together_stripe_test=; .*Max-Age=0/u), expect.stringMatching(/^together_checkout_test=; .*Max-Age=0/u)]));
    expect(await configWith('session=staff')).toBe(false);
  });

  it('clears both test states on the same host after a redirect test checkout session', async () => {
    const { studio, createSession } = setup();
    const { staffCookie, marker } = await sharedHostStates(studio);
    const session = await studio.request(API_PATHS.checkoutSession, { method: 'POST', headers: { ...studioHeaders, cookie: `session=staff; ${staffCookie}; ${marker}` },
      body: JSON.stringify({ productId: 'acme-published', email: 'someone@example.test', termsAccepted: true, expectedMode: 'test' }) });
    expect(session.status).toBe(200);
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ mode: 'test' }));
    expect(session.headers.getSetCookie()).toEqual(expect.arrayContaining([expect.stringMatching(/^together_stripe_test=; .*Max-Age=0/u), expect.stringMatching(/^together_checkout_test=; .*Max-Age=0/u)]));
  });
});

describe('surface document guard', () => {
  const studioOrigin = 'https://studio.example.net';
  const memberOrigin = 'https://example.net';
  const storefrontOrigin = 'https://shop.example.net';
  const checkoutOrigin = 'https://pay.example.net';
  const hosts = {
    studio: 'studio.example.net',
    shop: 'shop.example.net',
    pay: 'pay.example.net',
    main: 'example.net',
    alias: 'alias.example.net',
    platform: 'acme.localhost:48730',
  } as const;
  type HostKind = keyof typeof hosts;
  const hostKinds = Object.keys(hosts).filter((kind): kind is HostKind => kind in hosts);
  const surfaceDomains = [
    tenantDomainFixture({ id: 'd-main', tenantId: acme.id, domain: hosts.main, verified: true }),
    tenantDomainFixture({ id: 'd-alias', tenantId: acme.id, domain: hosts.alias, verified: true }),
    tenantDomainFixture({ id: 'd-studio', tenantId: acme.id, domain: hosts.studio, verified: true }),
    tenantDomainFixture({ id: 'd-shop', tenantId: acme.id, domain: hosts.shop, verified: true }),
    tenantDomainFixture({ id: 'd-pay', tenantId: acme.id, domain: hosts.pay, verified: true }),
  ];
  const assigned: Array<SurfaceAssignment & { tenantId: string }> = [
    { tenantId: acme.id, role: 'main', domainId: 'd-main' },
    { tenantId: acme.id, role: 'studio', domainId: 'd-studio' },
    { tenantId: acme.id, role: 'storefront', domainId: 'd-shop' },
    { tenantId: acme.id, role: 'checkout', domainId: 'd-pay' },
  ];
  const storedRow = (id: string, fromPath: string): TenantRedirect => ({
    id, tenantId: acme.id, fromPath, targetKind: 'path', targetId: null, targetPath: '/my/products', targetAnchor: null,
    permanent: false, locked: false, hitCount: 0, lastHitAt: null, origin: 'import', createdBy: null, createdAt: '1998-07-12T00:00:00.000Z',
  });

  const withoutSalesLinks: SalesLinkRepository = {
    list: async () => [], findById: async () => null, findBySlug: async () => null, save: async (_, next) => ok(next), delete: async () => ok(undefined),
  };
  const salesLinkRepository = (links: SalesLink[]): SalesLinkRepository => ({
    ...withoutSalesLinks,
    findBySlug: async (tenantId, slug) => links.find((link) => link.tenantId === tenantId && link.slug === slug) ?? null,
  });
  const guardedApp = (input: {
    assignments?: Array<SurfaceAssignment & { tenantId: string }>;
    builtinStorefront?: BuiltinStorefrontSwitch;
    storefrontSetting?: StorefrontSetting;
    settings?: Partial<TenantSettings>;
    storefrontDocuments?: (base: AppDeps) => StorefrontDocumentRenderer;
    products?: Product[];
    prices?: ProductPrice[];
    stock?: AppDeps['stock'];
    checkoutSnapshots?: NonNullable<AppDeps['checkoutSnapshots']>;
    salesLinks?: SalesLink[];
    files?: FakeObjectStorage;
    rows?: TenantRedirect[];
    authTrustedProxyHeader?: string;
    singleTenantMode?: boolean;
    domains?: TenantDomain[];
    failingAssignments?: boolean;
    domainsMissingFromSurfaceState?: string[];
  } = {}, build: typeof buildApp = buildApp) => {
    const base = deps({
      ...(input.singleTenantMode === true ? { tenants: [acme], singleTenantMode: true } : {}),
      ...(input.products === undefined ? {} : { products: input.products }),
      domains: input.domains ?? surfaceDomains,
      surfaceAssignments: input.assignments ?? assigned,
    });
    if (input.stock !== undefined) base.stock = input.stock;
    if (input.checkoutSnapshots !== undefined) base.checkoutSnapshots = input.checkoutSnapshots;
    if (input.authTrustedProxyHeader !== undefined) base.authTrustedProxyHeader = input.authTrustedProxyHeader;
    if (input.files !== undefined) Object.assign(base, { storage: input.files.storage, secretResolver: fakeStorageSecrets });
    const { prices } = input;
    if (prices !== undefined) {
      base.prices = { ...base.prices, listActiveByProducts: async (_, productIds) => prices.filter((price) => productIds.includes(price.productId)) };
    }
    const rows = input.rows ?? [];
    const surfaceReads = { domains: 0, assignments: 0 };
    const surfaceOrigins: AppDeps['surfaceOrigins'] = {
      ...base.surfaceOrigins,
      tenantDomains: {
        listByTenant: async (tenantId) => {
          surfaceReads.domains += 1;
          return (await base.surfaceOrigins.tenantDomains.listByTenant(tenantId))
            .filter((row) => !(input.domainsMissingFromSurfaceState ?? []).includes(row.domain));
        },
      },
      surfaceAssignments: {
        listByTenant: async (tenantId) => {
          surfaceReads.assignments += 1;
          if (input.failingAssignments === true) throw new Error('Assignment lookup failed');
          return base.surfaceOrigins.surfaceAssignments.listByTenant(tenantId);
        },
      },
    };
    const app = build({
      ...base,
      surfaceOrigins,
      salesLinkManagement: {
        salesLinks: salesLinkRepository(input.salesLinks ?? []), products: base.products, prices: base.prices, tenants: base.tenants, clock: base.clock, ids: base.ids,
        ...(input.stock === undefined ? {} : { stock: input.stock }),
      },
      builtinStorefront: input.builtinStorefront ?? base.builtinStorefront,
      ...(input.settings === undefined && input.storefrontSetting === undefined ? {} : {
        tenants: {
          ...base.tenants,
          findSettings: async (tenantId: string) => {
            const settings = await base.tenants.findSettings(tenantId);
            return settings === null ? null : {
              ...settings,
              ...input.settings,
              ...(input.storefrontSetting === undefined ? {} : { storefront: input.storefrontSetting }),
            };
          },
        },
      }),
      ...(input.storefrontDocuments === undefined ? {} : { storefrontDocuments: input.storefrontDocuments(base) }),
      redirects: {
        ...base.redirects,
        findByFromPath: async (tenantId, fromPath) =>
          rows.find((row) => row.tenantId === tenantId && row.fromPath === fromPath) ?? null,
      },
    });
    app.get('*', (c) => c.html('<main>Web app</main>'));
    const assignSurface = async (role: SurfaceAssignment['role'], domainId: string) => {
      const change = { id: 'reassigned', actorUserId: null, at: '1998-07-12T00:00:00.000Z' };
      expect(await base.surfaceAssignments.assign(acme.id, role, domainId, change)).toEqual(ok(undefined));
      invalidateSurfaceOrigins(acme.id, surfaceOrigins);
    };
    return { app, base, surfaceReads, assignSurface };
  };
  let buildUnguardedApp: typeof buildApp = buildApp;
  beforeAll(async () => {
    vi.resetModules();
    vi.doMock('./surface-document-guard.js', () => ({ surfaceDocumentResponse: async () => null }));
    buildUnguardedApp = (await import('./app.js')).buildApp;
    vi.doUnmock('./surface-document-guard.js');
  });
  const get = (app: Hono<AppVars>, host: string, path: string) =>
    app.request(`http://localhost${path}`, { headers: { host } });
  const policyOf = (response: Response) =>
    (response.headers.get('content-security-policy') ?? '').replaceAll(/'nonce-[^']+'/gu, "'nonce'");
  const answerOf = async (response: Response) => ({
    status: response.status,
    location: response.headers.get('location'),
    contentType: response.headers.get('content-type'),
    cacheControl: response.headers.get('cache-control'),
    policy: policyOf(response),
  });

  it.each<{ name: string; input: Parameters<typeof guardedApp>[0]; storefront: object }>([
    { name: 'nothing about the storefront while it is switched off', input: { builtinStorefront: 'disabled', storefrontSetting: { mode: 'external', externalOrigin: 'https://store.example.org' } }, storefront: {} },
    { name: 'the built-in mode', input: { builtinStorefront: 'enabled' }, storefront: { storefront: { mode: 'builtin', externalOrigin: null } } },
    {
      name: 'the external mode and its address',
      input: { builtinStorefront: 'enabled', storefrontSetting: { mode: 'external', externalOrigin: 'https://store.example.org' } },
      storefront: { storefront: { mode: 'external', externalOrigin: 'https://store.example.org' } },
    },
  ])('publishes $name in the public surface map and nothing else new', async ({ input, storefront }) => {
    const response = await get(guardedApp(input).app, hosts.main, API_PATHS.publicSurfaces);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        surfaces: ['member'],
        origins: { studio: studioOrigin, member: memberOrigin, storefront: storefrontOrigin, checkout: checkoutOrigin },
        ...storefront,
      },
    });
  });

  type Expected = number | string;
  const everyHost = (expected: Expected): Record<HostKind, Expected> =>
    ({ studio: expected, shop: expected, pay: expected, main: expected, alias: expected, platform: expected });
  const studioPath = (path: string): Record<HostKind, Expected> =>
    ({ studio: 200, shop: 404, pay: 404, main: `${studioOrigin}${path}`, alias: `${studioOrigin}${path}`, platform: `${studioOrigin}${path}` });
  const memberPath = (path: string): Record<HostKind, Expected> =>
    ({ studio: `${memberOrigin}${path}`, shop: `${memberOrigin}${path}`, pay: `${memberOrigin}${path}`, main: 200, alias: 200, platform: 200 });
  const signInPath = (path: string): Record<HostKind, Expected> => ({ ...memberPath(path), studio: 200 });
  const checkoutPath = (path: string): Record<HostKind, Expected> =>
    ({ ...everyHost(`${checkoutOrigin}${path}`), pay: 200 });
  const everyHostAnswers: Array<[string, Expected]> = [
    ['/assets/app.js', 200],
    ['/favicon.ico', 200],
    ['/color-scheme.js', 200],
    ['/legal/terms', 404],
    ['/legal/terms/v/1', 404],
    ['/marketing/forms/newsletter', 404],
    ['/marketing/confirm/token', 412],
    ['/u/token', 412],
    ['/link/guide', '/'],
    ['/courses/javascript', 200],
    ['/robots.txt', 200],
    ['/sitemap.xml', 200],
    ['/manifest.webmanifest', 200],
    ['/.well-known/together-domain-check', 404],
    ['/unknown/page', 200],
  ];
  const pathTable: Array<[string, Record<HostKind, Expected>]> = [
    ['/', { studio: `${studioOrigin}/panel`, shop: 404, pay: `${memberOrigin}/`, main: 200, alias: 200, platform: 200 }],
    ['/?utm_source=mail', { studio: `${studioOrigin}/panel?utm_source=mail`, shop: 404, pay: `${memberOrigin}/?utm_source=mail`, main: 200, alias: 200, platform: 200 }],
    ...['/panel', '/panel/settings/redirects?tab=rows'].map((path): [string, Record<HostKind, Expected>] => [path, studioPath(path)]),
    ...['/start', '/search?q=one', '/my', '/my/products?utm_source=mail', '/account', '/notifications', '/messages/one', '/community',
      '/survey/feedback?ref=mail', '/register', `${EMAIL_CHANGE_CONFIRM_PATH}?token=one`]
      .map((path): [string, Record<HostKind, Expected>] => [path, memberPath(path)]),
    ...['/login?next=%2Fmy', '/forgot-password', '/reset-password?token=one']
      .map((path): [string, Record<HostKind, Expected>] => [path, signInPath(path)]),
    ...['/shop', '/shop?utm_source=mail', '/p/one', '/cart', '/brand.css', '/shop/images/logo']
      .map((path): [string, Record<HostKind, Expected>] => [path, everyHost(404)]),
    ...['/checkout/product-1?status=cancelled', `${HOSTED_CART_PATH}?utm_source=mail`, '/offer/bundle?status=success', '/offer/bundle?checkout=together&status=cancelled']
      .map((path): [string, Record<HostKind, Expected>] => [path, checkoutPath(path)]),
    ['/offer/bundle?utm_source=mail', { ...checkoutPath('/offer/bundle?utm_source=mail'), pay: 404 }],
    ...everyHostAnswers.map(([path, expected]): [string, Record<HostKind, Expected>] => [path, everyHost(expected)]),
  ];

  it.each(pathTable.flatMap(([path, expected]) => hostKinds.map((kind) => [kind, path, expected[kind]] as const)))(
    'answers %s host %s with %s',
    async (kind, path, expected) => {
      const response = await get(guardedApp().app, hosts[kind], path);

      expect(response.status).toBe(typeof expected === 'number' ? expected : 302);
      expect(response.headers.get('location')).toBe(typeof expected === 'number' ? null : expected);
    },
  );

  it('answers every path that every host serves exactly as a workspace whose hosts serve every surface', async () => {
    const guarded = guardedApp().app;
    const reference = guardedApp({}, buildUnguardedApp).app;
    expect((await get(reference, hosts.shop, '/panel')).status).toBe(200);
    for (const kind of hostKinds) {
      for (const [path] of everyHostAnswers) {
        expect(await answerOf(await get(guarded, hosts[kind], path)), `${kind} ${path}`)
          .toEqual(await answerOf(await get(reference, hosts[kind], path)));
      }
    }
  });

  it('never answers a Studio path on a public host with a redirect or the Studio address', async () => {
    const { app } = guardedApp();
    for (const host of [hosts.shop, hosts.pay]) {
      for (const path of ['/panel', '/panel/', '/panel/settings?tab=rows', '/PANEL/settings', '/%70anel/orders', '//panel', '/panel/app.js']) {
        const response = await get(app, host, path);

        expect(response.status, `${host} ${path}`).toBe(404);
        expect(response.headers.get('location'), `${host} ${path}`).toBeNull();
        expect(await response.text(), `${host} ${path}`).not.toContain(hosts.studio);
        expect([...response.headers.values()].join('\n'), `${host} ${path}`).not.toContain(hosts.studio);
      }
    }
  });

  it('answers 404 without a redirect for a path whose decoded separators climb out of its surface', async () => {
    const { app } = guardedApp();
    const paths = ['/panel/..%2Flegal', '/panel/..%5Clegal', '/panel/..%2Fcheckout/x', '/panel/..%2Fstart', '/panel/..%2F..%2Fcourses/x',
      '/panel/x/..%2F..%2Fassets/a', '/panel/..%252Flegal', '/PANEL/..%2fLegal', '/panel/%252E%252E/x', '/panel/%FF..%2F..%2Flegal'];
    for (const host of Object.values(hosts)) {
      for (const path of paths) {
        const response = await get(app, host, path);

        expect(response.status, `${host} ${path}`).toBe(404);
        expect(response.headers.get('location'), `${host} ${path}`).toBeNull();
        expect(await response.text(), `${host} ${path}`).not.toContain('Web app');
      }
    }
  });

  describe('on the hosts of a workspace whose four surfaces all have their own domain', () => {
    const memberHost = 'member.example.net';
    const everySurfaceOverridden = {
      domains: [...surfaceDomains, tenantDomainFixture({ id: 'd-member', tenantId: acme.id, domain: memberHost, verified: true })],
      assignments: [...assigned, { tenantId: acme.id, role: 'member' as const, domainId: 'd-member' }],
    };
    const servingNoSurface = [hosts.main, hosts.alias, hosts.platform];

    it.each(servingNoSurface.flatMap((host) => ([
      ['/panel', 404],
      ['/', 404],
      ['/login?next=%2Fmy', `https://${memberHost}/login?next=%2Fmy`],
      ['/my/products?utm_source=mail', `https://${memberHost}/my/products?utm_source=mail`],
      ['/checkout/one?status=cancelled', `${checkoutOrigin}/checkout/one?status=cancelled`],
    ] as const).map(([path, expected]) => [host, path, expected] as const)))('answers %s %s with %s', async (host, path, expected) => {
      const { app } = guardedApp(everySurfaceOverridden);
      const response = await get(app, host, path);

      expect(response.status).toBe(typeof expected === 'number' ? expected : 302);
      expect(response.headers.get('location')).toBe(typeof expected === 'number' ? null : expected);
      if (typeof expected === 'number') return;
      const target = new URL(expected);
      const followed = await get(app, target.host, `${target.pathname}${target.search}`);
      expect(followed.status).toBe(200);
      expect(followed.headers.get('location')).toBeNull();
    });

    it('keeps the current answers on a host verified after the cached surface state was read', async () => {
      const { app } = guardedApp({ ...everySurfaceOverridden, domainsMissingFromSurfaceState: [hosts.alias] });
      for (const path of ['/panel', '/', '/login', '/my/products', '/checkout/one']) {
        const response = await get(app, hosts.alias, path);

        expect(response.status, path).toBe(200);
        expect(response.headers.get('location'), path).toBeNull();
      }
    });
  });

  const undecodablePathTable: Array<[string, Record<HostKind, Expected>]> = [
    ...['/%70anel/%FF', '/panel/%FF'].map((path): [string, Record<HostKind, Expected>] => [path, studioPath(path)]),
    ['/%6Dy/products%FF', memberPath('/%6Dy/products%FF')],
    ['/%63heckout/one%FF', checkoutPath('/%63heckout/one%FF')],
  ];
  it.each(undecodablePathTable.flatMap(([path, expected]) => (['shop', 'pay', 'main'] as const).map((kind) => [kind, path, expected[kind]] as const)))(
    'answers %s host %s, which holds an escape that does not decode, with %s',
    async (kind, path, expected) => {
      const response = await get(guardedApp().app, hosts[kind], path);

      expect(response.status).toBe(typeof expected === 'number' ? expected : 302);
      expect(response.headers.get('location')).toBe(typeof expected === 'number' ? null : expected);
    },
  );

  it.each([
    [hosts.main, '//checkout/one', `${checkoutOrigin}//checkout/one`],
    [hosts.main, '/\\checkout/one', `${checkoutOrigin}//checkout/one`],
    [hosts.main, '/%2F%2Fcheckout/one', `${checkoutOrigin}/%2F%2Fcheckout/one`],
    [hosts.main, '/%5Ccheckout/one', `${checkoutOrigin}/%5Ccheckout/one`],
    [hosts.alias, '//panel/settings', `${studioOrigin}//panel/settings`],
    [hosts.pay, '//my/products?next=//example.org', `${memberOrigin}//my/products?next=//example.org`],
    [hosts.pay, '/%2F%2Fmy/products', `${memberOrigin}/%2F%2Fmy/products`],
    [hosts.shop, '/\\login', `${memberOrigin}//login`],
  ])('keeps the redirect for %s %s on the surface origin', async (host, path, location) => {
    const response = await get(guardedApp().app, host, path);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(new URL(response.headers.get('location') ?? '').origin).toBe(new URL(location).origin);
  });

  it('answers stored redirect rows on every host before the surface rule, under any surface prefix', async () => {
    const rows = [
      storedRow('row-old-page', '/old/page'),
      storedRow('row-panel', '/panel/old-report'),
      storedRow('row-member', '/my/old-library'),
      storedRow('row-shop', '/shop/old-catalogue'),
      storedRow('row-product', '/p/old-product'),
      storedRow('row-cart', '/cart'),
      storedRow('row-checkout', '/checkout/old-product'),
    ];
    const { app } = guardedApp({ rows });
    for (const kind of hostKinds) {
      for (const row of rows) {
        const response = await get(app, hosts[kind], `${row.fromPath}?utm_source=mail`);

        expect(response.status, `${kind} ${row.fromPath}`).toBe(302);
        expect(response.headers.get('location'), `${kind} ${row.fromPath}`).toBe('/my/products?utm_source=mail');
      }
    }
  });

  const checkoutFormPolicy = (response: Response) => {
    const directives = parseCsp(response);
    expect(directives.get('script-src')).toEqual(new Set([
      "'self'", scriptNonce(directives), 'https://geowidget.inpost.pl',
    ]));
    expect(directives.get('style-src')).toEqual(new Set(["'self'", "'unsafe-inline'", 'https://geowidget.inpost.pl']));
    expect(directives.get('connect-src')).toEqual(new Set(["'self'", 'https:']));
    expect(directives.get('frame-src')).toEqual(new Set(['https:']));
    return policyOf(response);
  };
  const checkoutSuccessPolicy = (response: Response) => {
    const directives = parseCsp(response);
    expect(directives.get('script-src')).toEqual(new Set([
      "'self'", scriptNonce(directives), 'https://www.googletagmanager.com/gtag/', 'https://connect.facebook.net',
    ]));
    expect(directives.get('style-src')).toEqual(new Set(["'self'", "'unsafe-inline'"]));
    expect(directives.get('connect-src')).toEqual(new Set(["'self'", 'https:']));
    expect(directives.get('frame-src')).toEqual(new Set(['https:']));
    return policyOf(response);
  };

  it('gives a checkout document on a separate Checkout host the decided checkout policy', async () => {
    const { app } = guardedApp();
    const form = await get(app, hosts.pay, '/checkout/product-1');
    const success = await get(app, hosts.pay, '/checkout/product-1?status=success');

    expect(form.status).toBe(200);
    expect(success.status).toBe(200);
    const shared = guardedApp({ assignments: [] }).app;
    expect(checkoutFormPolicy(form)).toBe(checkoutFormPolicy(await get(shared, hosts.main, '/checkout/product-1')));
    expect(checkoutSuccessPolicy(success)).toBe(checkoutSuccessPolicy(await get(shared, hosts.main, '/checkout/product-1?status=success')));
  });

  it('gives a checkout document on a host shared with the Member area the same policy', async () => {
    const { app } = guardedApp({ assignments: [{ tenantId: acme.id, role: 'main', domainId: 'd-main' }] });
    const form = await get(app, hosts.main, '/checkout/product-1?status=cancelled');
    const success = await get(app, hosts.alias, '/checkout/product-1?status=success');

    expect(form.status).toBe(200);
    expect(success.status).toBe(200);
    checkoutFormPolicy(form);
    checkoutSuccessPolicy(success);
    expect(policyOf(await get(app, hosts.main, '/my/products'))).not.toContain('stripe');
  });

  const splitSurfaceSalesLinkApp = async () => {
    const h = await directSalesLinkApp();
    h.base.tenantDomains = tenantDomainRepositoryStub({
      findByDomain: async (domain) => surfaceDomains.find((candidate) => candidate.domain === domain) ?? null,
      findAnyByDomain: async (domain) => surfaceDomains.find((candidate) => candidate.domain === domain) ?? null,
      listByTenant: async (tenantId) => surfaceDomains.filter((candidate) => candidate.tenantId === tenantId),
    });
    h.base.surfaceOrigins = {
      ...h.base.surfaceOrigins,
      tenantDomains: { listByTenant: async () => surfaceDomains },
      surfaceAssignments: { listByTenant: async () => assigned.map(({ role, domainId }) => ({ role, domainId })) },
    };
    return h;
  };

  it('renders the sales-link checkout only on the Checkout host and redirects to it elsewhere', async () => {
    const h = await splitSurfaceSalesLinkApp();

    const page = await get(h.app, hosts.pay, '/offer/bundle?utm_source=mail');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Complete bundle');
    for (const host of [hosts.main, hosts.alias, hosts.shop, hosts.studio, hosts.platform]) {
      const response = await get(h.app, host, '/offer/bundle?utm_source=mail');
      expect(response.status, host).toBe(302);
      expect(response.headers.get('location'), host).toBe(`${checkoutOrigin}/offer/bundle?utm_source=mail`);
    }
  });

  describe('behind the Kubernetes edge', () => {
    const edge = committedCaddyEdge();
    const appBehindEdge = async () => {
      const { app } = await splitSurfaceSalesLinkApp();
      app.get('*', forwardedPathNotFound);
      app.get('*', (c) => c.html(`<main>Web app ${c.req.path}</main>`));
      return async (host: string, path: string) => {
        const { rewrite } = edge(path);
        const response = await get(app, host, rewrite === undefined ? path : `${rewrite}${new URL(path, checkoutOrigin).search}`);
        const { headers } = edge(path, response.headers, '', response.status);
        return new Response(response.body, { status: response.status, headers });
      };
    };
    const offerDocuments = [
      '/offer/bundle?checkout=together', '/offer/bundle?status=success', '/offer/bundle?status=cancelled',
      '/offer/bundle?checkout=together&status=success', '/offer/bundle?utm_source=mail&checkout=together',
    ];

    it.each(offerDocuments)('redirects %s to the Checkout host from every other host', async (path) => {
      const request = await appBehindEdge();
      for (const host of [hosts.main, hosts.alias, hosts.shop, hosts.studio, hosts.platform]) {
        const response = await request(host, path);
        expect(response.status, host).toBe(302);
        expect(response.headers.get('location'), host).toBe(`${checkoutOrigin}${path}`);
        expect(policyOf(response), host).not.toMatch(/stripe|inpost|googletagmanager|facebook/u);
      }
    });

    it.each(offerDocuments)('serves the web app for %s on the Checkout host at its own path', async (path) => {
      const request = await appBehindEdge();
      const response = await request(hosts.pay, path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('<main>Web app /offer/bundle</main>');
    });

    it.each(['/assets/app.js', '/favicon.ico'])('serves the shared file %s on every host', async (path) => {
      const request = await appBehindEdge();
      for (const host of Object.values(hosts)) expect((await request(host, path)).status, host).toBe(200);
    });
  });

  it('hands built-in storefront documents to the storefront seam and answers 404 without one', async () => {
    const storefrontDocuments = vi.fn<StorefrontDocumentRenderer>(async ({ document, url }) =>
      new Response(`${document} ${url.pathname}${url.search}`, { status: 200, headers: { 'content-type': 'text/html' } }));
    const { app } = guardedApp({ builtinStorefront: 'enabled', storefrontDocuments: () => storefrontDocuments });
    const answers = await Promise.all([
      [hosts.shop, '/'], [hosts.shop, '/p/one?utm_source=mail'], [hosts.shop, '/cart'], [hosts.shop, '/offer/bundle'],
      [hosts.main, '/p/one?utm_source=mail'], [hosts.shop, '/shop?utm_source=mail'],
    ].map(async ([host = '', path = '']) => {
      const response = await get(app, host, path);
      return [response.status, response.headers.get('location') ?? await response.text()];
    }));

    expect(answers).toEqual([
      [200, 'catalogue /'],
      [200, 'product /p/one?utm_source=mail'],
      [200, 'cart /cart'],
      [200, 'offer_page /offer/bundle'],
      [302, `${storefrontOrigin}/p/one?utm_source=mail`],
      [302, `${storefrontOrigin}/?utm_source=mail`],
    ]);
    expect(storefrontDocuments.mock.calls.every(([request]) => request.tenant.id === acme.id)).toBe(true);
    const withoutSeam = guardedApp({ builtinStorefront: 'enabled' }).app;
    expect((await get(withoutSeam, hosts.shop, '/p/one')).status).toBe(404);
  });

  describe('with the built-in storefront', () => {
    const storefrontModes = [
      ['the deployment switch off', { builtinStorefront: 'disabled', storefrontSetting: { mode: 'builtin', externalOrigin: null } }],
      ['an external storefront', { builtinStorefront: 'enabled', storefrontSetting: { mode: 'external', externalOrigin: 'https://example.org' } }],
      ['the built-in storefront', { builtinStorefront: 'enabled', storefrontSetting: { mode: 'builtin', externalOrigin: null } }],
    ] as const;
    const storefrontRedirect = (path: string): Record<HostKind, Expected> => ({ ...everyHost(`${storefrontOrigin}${path}`), shop: 404 });
    const builtinAnswers = new Map<string, Partial<Record<HostKind, Expected>>>([
      ['/', { shop: 200, pay: `${storefrontOrigin}/` }],
      ['/?utm_source=mail', { shop: 200, pay: `${storefrontOrigin}/?utm_source=mail` }],
      ['/shop', { ...everyHost(`${storefrontOrigin}/shop`), shop: `${storefrontOrigin}/` }],
      ['/shop?utm_source=mail', { ...everyHost(`${storefrontOrigin}/shop?utm_source=mail`), shop: `${storefrontOrigin}/?utm_source=mail` }],
      ['/p/one', storefrontRedirect('/p/one')],
      ['/cart', { ...storefrontRedirect('/cart'), shop: 200 }],
      ['/shop/images/logo', storefrontRedirect('/shop/images/logo')],
      ['/brand.css', { ...everyHost(`${storefrontOrigin}/brand.css`), shop: 200 }],
      ...([
        ['/offer/bundle?utm_source=mail', 404],
        ['/offer/bundle?status=success', `${checkoutOrigin}/offer/bundle?status=success`],
        ['/offer/bundle?checkout=together&status=cancelled', `${checkoutOrigin}/offer/bundle?checkout=together&status=cancelled`],
      ] as const)
        .map(([path, shop]): [string, Partial<Record<HostKind, Expected>>] => [path, {
          studio: `${storefrontOrigin}${path}`, shop, main: `${storefrontOrigin}${path}`,
          alias: `${storefrontOrigin}${path}`, platform: `${storefrontOrigin}${path}`,
        }]),
    ]);
    const storefrontApp = (mode: (typeof storefrontModes)[number][1], input: Parameters<typeof guardedApp>[0] = {}) =>
      guardedApp({
        ...input, ...mode,
        storefrontDocuments: (base) => storefrontDocumentRenderer({ ...base, salesLinks: salesLinkRepository(input.salesLinks ?? []) }),
      });

    it.each(storefrontModes.flatMap(([name, mode]) => pathTable.flatMap(([path, expected]) =>
      hostKinds.map((kind) => [name, kind, path, mode.builtinStorefront === 'enabled' && mode.storefrontSetting.mode === 'builtin'
        ? builtinAnswers.get(path)?.[kind] ?? expected[kind] : expected[kind], mode] as const))))(
      'answers with %s on the %s host %s with %s',
      async (_name, kind, path, expected, mode) => {
        const response = await get(storefrontApp(mode).app, hosts[kind], path);

        expect(response.status).toBe(typeof expected === 'number' ? expected : 302);
        expect(response.headers.get('location')).toBe(typeof expected === 'number' ? null : expected);
      },
    );

    it.each(storefrontModes.slice(0, 2))('answers every table path with %s exactly as a deployment without the storefront', async (_name, mode) => {
      const app = storefrontApp(mode).app;
      const reference = guardedApp().app;
      for (const kind of hostKinds) {
        for (const [path] of pathTable) {
          expect(await answerOf(await get(app, hosts[kind], path)), `${kind} ${path}`)
            .toEqual(await answerOf(await get(reference, hosts[kind], path)));
        }
      }
    });

    it('answers every table path the storefront does not decide exactly as a deployment without it', async () => {
      const app = storefrontApp(storefrontModes[2][1]).app;
      const reference = guardedApp().app;
      for (const kind of hostKinds) {
        for (const [path] of pathTable.filter(([candidate]) => !builtinAnswers.has(candidate))) {
          expect(await answerOf(await get(app, hosts[kind], path)), `${kind} ${path}`)
            .toEqual(await answerOf(await get(reference, hosts[kind], path)));
        }
      }
    });

    it('keeps the current answers on a host the cached surface state does not know yet', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { domainsMissingFromSurfaceState: [hosts.shop] });
      for (const path of ['/', '/shop', '/p/one', '/brand.css']) {
        const response = await get(app, hosts.shop, path);

        expect(response.status, path).toBe(200);
        expect(await response.text(), path).toBe('<main>Web app</main>');
      }
    });

    it('reads the workspace settings only for the documents the storefront decides, and only with the switch on', async () => {
      for (const [, mode] of storefrontModes) {
        const { app, base } = storefrontApp(mode);
        const settingsReads = vi.spyOn(base.tenants, 'findSettings');
        for (const path of ['/panel', '/my/products', '/login', '/checkout/one', '/assets/app.js']) await get(app, hosts.main, path);
        expect(settingsReads).not.toHaveBeenCalled();
      }
    });

    it.each([
      ['main', '/', 200, null],
      ['studio', '/', 302, `${studioOrigin}/panel`],
      ['pay', '/offer/x?status=success', 200, null],
      ['pay', '/offer/x?status=cancelled', 200, null],
    ] as const)('answers %s %s without reading the workspace settings', async (kind, path, status, location) => {
      const { app, base } = storefrontApp(storefrontModes[2][1]);
      const settingsReads = vi.spyOn(base.tenants, 'findSettings').mockRejectedValue(new Error('Settings lookup failed'));
      const response = await get(app, hosts[kind], path);

      expect(response.status).toBe(status);
      expect(response.headers.get('location')).toBe(location);
      expect(settingsReads).not.toHaveBeenCalled();
    });

    it('reads the workspace settings for an offer on a Checkout host as often as a deployment without the storefront', async () => {
      const readsOf = async ({ app, base }: ReturnType<typeof guardedApp>) => {
        const settingsReads = vi.spyOn(base.tenants, 'findSettings');
        await get(app, hosts.pay, '/offer/x');
        return settingsReads.mock.calls.length;
      };

      expect(await readsOf(guardedApp())).toBe(1);
      expect(await readsOf(storefrontApp(storefrontModes[2][1]))).toBe(1);
    });

    it.each([hosts.shop, 'SHOP.example.net', `${hosts.shop}:443`, `${hosts.shop}:8443`])(
      'renders the same-host logo and favicon for the request host %s',
      async (requestHost) => {
        const { app } = storefrontApp(storefrontModes[2][1], { settings: { logoUrl: '/logo.png', faviconUrl: '/icon.png' } });
        const html = await (await get(app, requestHost, '/')).text();

        expect(html).toContain('src="/logo.png"');
        expect(html).toContain('href="/icon.png"');
      },
    );

    it.each([
      ['logo', { logoUrl: `https://${hosts.shop}:443/logo.png`, faviconUrl: `http://${hosts.shop}:80/icon.png` }, 'src="/logo.png"', 'icon.png'],
      ['favicon', { logoUrl: `http://${hosts.shop}/logo.png`, faviconUrl: `https://${hosts.shop}:443/icon.png` }, 'href="/icon.png"', 'logo.png'],
    ])('renders only the %s stored on the effective port of the request host', async (_name, settings, rendered, dropped) => {
      const { app } = storefrontApp(storefrontModes[2][1], { settings });
      const html = await (await get(app, hosts.shop, '/')).text();

      expect(html).toContain(rendered);
      expect(html).not.toContain(dropped);
    });

    it('keeps the checkout policy of checkout documents unchanged', async () => {
      const app = storefrontApp(storefrontModes[2][1]).app;
      const reference = guardedApp().app;
      for (const path of ['/checkout/product-1', '/checkout/product-1?status=success', '/checkout/product-1?status=cancelled']) {
        expect(policyOf(await get(app, hosts.pay, path)), path).toBe(policyOf(await get(reference, hosts.pay, path)));
      }
    });

    const brandedSettings: Partial<TenantSettings> = {
      defaultLanguage: 'en',
      accentColor: '#22aa66',
      accentLight: '#116633',
      logoUrl: `/api/public/assets/logo/acme.png`,
      logoDarkUrl: 'https://cdn.example.org/logo-dark.png',
      faviconUrl: '//cdn.example.org/favicon.ico',
      termsUrl: 'https://example.org/terms',
      privacyUrl: 'javascript:alert(1)',
      supportUrl: 'https://example.org/support',
      supportEmail: 'help@example.org',
      socialLinks: [{ label: 'Video', url: 'https://video.example.org/acme' }],
    };
    const linkedAddresses = [`${memberOrigin}/`, 'https://example.org/terms', 'https://example.org/support', 'https://video.example.org/acme'];
    const referencedAddresses = (html: string) => [...html.matchAll(/<(\w+)\b([^>]*)>/gu)].flatMap(([, tag = '', attributes = '']) =>
      [...attributes.matchAll(/\b(src|srcset|href|action|data|poster)="([^"]*)"/gu)].map(([, name = '', value = '']) => ({ tag, name, value })));
    const pageOf = async (path: string, init: { cookie?: string } = {}) => {
      const { app } = storefrontApp(storefrontModes[2][1], { settings: brandedSettings, products: [] });
      return app.request(`http://localhost${path}`, { headers: { host: hosts.shop, ...(init.cookie === undefined ? {} : { cookie: init.cookie }) } });
    };

    it('renders the catalogue shell readable without scripts, with no cookie, no third-party address and the storefront policy', async () => {
      const response = await pageOf('/', { cookie: 'better-auth.session_token=session-one; together_impersonation=one' });
      const html = await response.text();
      const directives = parseCsp(response);
      const nonce = scriptNonce(directives);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('cache-control')).toBe('private, max-age=30');
      expect(response.headers.get('vary')).toBe('Host, x-tenant');
      expect(response.headers.get('content-security-policy')).toBe([
        "default-src 'self'",
        `script-src 'self' ${nonce}`,
        `style-src 'self' ${nonce}`,
        "img-src 'self'",
        "font-src 'self'",
        "connect-src 'self'",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self' https://pay.example.net",
        "frame-ancestors 'none'",
      ].join('; '));
      expect(directives.get('form-action')).toEqual(new Set(["'self'", checkoutOrigin]));
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('<span>Acme</span>');
      expect(html).toContain('No products are available yet.');
      expect(html).toContain(`<style nonce="${nonce.slice("'nonce-".length, -1)}">`);
      expect(html).not.toMatch(/<script|\sstyle="|\son\w+=/iu);
      expect(html).not.toContain('help@example.org');
      expect(html).not.toContain('javascript:');
      for (const { tag, name, value } of referencedAddresses(html)) {
        const address = new URL(value, `https://${hosts.shop}/`);
        if (tag === 'a' && name === 'href' && address.origin !== `https://${hosts.shop}`) {
          expect(linkedAddresses, value).toContain(address.toString());
        } else {
          expect(address.origin, `${tag} ${name} ${value}`).toBe(`https://${hosts.shop}`);
        }
      }
      expect(referencedAddresses(html).map(({ value }) => value)).toEqual(expect.arrayContaining(['/brand.css', '/api/public/assets/logo/acme.png', ...linkedAddresses]));
    });

    it('renders no logo or favicon whose path on the request host reads as an address on another origin', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], {
        settings: {
          ...brandedSettings,
          logoUrl: `https://${hosts.shop}//cdn.example.org/logo.png`,
          logoDarkUrl: '/.//cdn.example.org/logo-dark.png',
          faviconUrl: '/.//cdn.example.org/favicon.ico',
        },
      });
      const html = await (await get(app, hosts.shop, '/')).text();

      expect(html).toContain('<span>Acme</span>');
      expect(html).not.toContain('cdn.example.org');
      expect(referencedAddresses(html).filter(({ tag }) => tag !== 'a')).toEqual([
        { tag: 'link', name: 'href', value: `${storefrontOrigin}/` },
        { tag: 'link', name: 'href', value: '/brand.css' },
      ]);
    });

    it('serves the not-found page in the shell with 404 and the storefront policy', async () => {
      for (const path of ['/p/one', '/cart/one', '/shop/extra']) {
        const response = await pageOf(path);
        const html = await response.text();

        expect(response.status, path).toBe(404);
        expect(response.headers.get('content-type'), path).toBe('text/html; charset=UTF-8');
        expect(response.headers.get('set-cookie'), path).toBeNull();
        expect(parseCsp(response).get('default-src'), path).toEqual(new Set(["'self'"]));
        expect(html, path).toContain('Page not found');
        expect(html, path).toContain('<a href="/">Back to the shop</a>');
      }
    });

    it('serves the brand stylesheet built from the branding settings', async () => {
      const response = await pageOf('/brand.css', { cookie: 'better-auth.session_token=session-one' });

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(await response.text()).toContain('--brand-accent-dark-scheme: #22aa66;');
    });

    const offered = (id: string, overrides: Partial<Product> = {}): Product => ({ ...product({ id, tenantId: acme.id, title: `Title ${id}`, published: true }), ...overrides });
    const oneTimePrice = (productId: string, amountCents: number): ProductPrice => ({
      id: `price-${productId}`, tenantId: acme.id, productId, kind: 'one_time', interval: null, active: true, amountCents, currency: 'PLN',
      createdAt: '1998-07-12T00:00:00.000Z',
    });
    const shopStock = createStockRepositoryFake();
    shopStock.track(acme.id, 'poster-small', 5, 5);
    shopStock.track(acme.id, 'mug', 0);
    const shopInput = {
      settings: {
        ...brandedSettings, ogTitle: 'Private sharing title', ogDescription: 'Private sharing text', billingPortalUrl: 'https://billing.example.org/private',
        bunnyStreamLibraryId: 'private-library',
      },
      products: [
        offered('poster-small', { variantGroup: 'poster', variantLabel: 'Small', coverUrl: '/api/public/assets/cover/poster.png', legacyId: 'private-legacy' }),
        offered('poster-large', { variantGroup: 'poster', variantLabel: 'Large', coverUrl: 'https://cdn.example.org/poster.png' }),
        offered('mug', { priceCents: 3950 }),
        offered('draft', { published: false }),
        offered('unlisted', { visibility: 'unlisted' }),
        offered('links-only', { salesChannel: 'sales_links_only' }),
        product({ id: 'foreign', tenantId: 't-globex', title: 'Title foreign', published: true }),
      ],
      prices: [oneTimePrice('poster-small', 4900), oneTimePrice('poster-large', 6900)],
      stock: shopStock.repository,
    } satisfies Parameters<typeof guardedApp>[0];
    const cardsOf = (html: string) => [...html.matchAll(/<li class="product">(.*?)<\/li>/gu)].map(([, card = '']) =>
      [...card.matchAll(/>([^<]+)</gu)].map(([, text]) => text));

    it.each([
      ['/ on a dedicated shop host', assigned, hosts.shop, '/'],
      ['/shop on a host that also serves the member area', assigned.filter(({ role }) => role !== 'storefront'), hosts.main, '/shop'],
    ] as const)('lists the products of the public offer at %s', async (_name, assignments, host, path) => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...shopInput, assignments: [...assignments] });
      const response = await get(app, host, path);
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, max-age=30');
      expect(response.headers.get('vary')).toBe('Host, x-tenant');
      expect(cardsOf(html)).toEqual([
        ['Title poster-small', 'from PLN\u00a049', 'Low stock'],
        ['Title poster-large', 'from PLN\u00a049', 'Available'],
        ['Title mug', 'PLN\u00a039.50', 'Sold out'],
      ]);
      expect(html).toContain('<img src="/api/public/assets/cover/poster.png" alt="" loading="lazy">');
      expect(html).toContain(`<a href="${path}">${storefrontCopyEn.catalogueLink}</a>`);
      expect(html).not.toMatch(/<script|\sstyle="|\son\w+=/iu);
    });

    it('keeps the member area home at / on a host that serves the catalogue at /shop', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...shopInput, assignments: assigned.filter(({ role }) => role !== 'storefront') });

      expect(await (await get(app, hosts.main, '/')).text()).toBe('<main>Web app</main>');
    });

    it('shows no value on the catalogue that the public offer does not answer', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], shopInput);
      const html = await (await get(app, hosts.shop, '/')).text();
      const body: unknown = await (await get(app, hosts.shop, API_PATHS.publicOffer)).json();
      const { tenant, products } = z.object({ data: publicOfferOutputSchema }).parse(body).data;
      const amounts = products.flatMap(({ priceCents, currency, prices }) => [{ amountCents: priceCents, currency }, ...prices])
        .map(({ amountCents, currency }) => formatDirectSalesLinkMoney('en', amountCents, currency));
      const offeredText = new Set([
        ...Object.values(storefrontCopyEn), `${storefrontCopyEn.catalogueTitle} · ${tenant.name}`, tenant.name,
        ...tenant.socialLinks.map(({ label }) => label), ...products.map(({ title }) => title),
        ...amounts, ...amounts.map((amount) => storefrontCopyEn.priceFrom.replace('{price}', amount)),
      ]);
      const offeredAddresses = new Set([
        '/', '/brand.css', '#main', `${storefrontOrigin}/`, tenant.branding.logoUrl, tenant.legal.termsUrl, tenant.support.url,
        ...tenant.socialLinks.map(({ url }) => url), ...products.map(({ coverUrl }) => coverUrl), ...products.map(({ slug }) => `/p/${slug}`),
      ]);
      const text = [...html.matchAll(/<(\/?\w+)\b[^>]*>([^<]+)/gu)].flatMap(([, tag, value = '']) => tag === 'style' ? [] : [value]);

      expect(text.filter((value) => !offeredText.has(value))).toEqual([]);
      expect(referencedAddresses(html).map(({ value }) => value).filter((value) => !offeredAddresses.has(value))).toEqual([]);
      expect(cardsOf(html).map(([title]) => title)).toEqual(products.map(({ title }) => title));
      expect(html).not.toMatch(/private|unlisted|draft|links-only|foreign/iu);
    });

    const bundleLink = salesLinkSchema.parse({
      id: 'link', tenantId: acme.id, slug: 'bundle', title: 'Private internal title', heading: 'Complete bundle', description: '**Both** items',
      productIds: ['print', 'mug'], active: true, revision: 1, createdAt: '1998-07-12T00:00:00.000Z', updatedAt: '1998-07-12T00:00:00.000Z',
    });
    const salesLinkInput = {
      settings: { defaultLanguage: 'en' },
      products: [
        offered('print', { visibility: 'unlisted', vatRate: 23 }), offered('mug', { salesChannel: 'sales_links_only', vatRate: 23 }), offered('poster & frame'),
        offered('draft', { published: false }),
      ],
      prices: [oneTimePrice('print', 4900), oneTimePrice('mug', 3950)],
      salesLinks: [bundleLink],
    } satisfies Parameters<typeof guardedApp>[0];
    const withoutStorefrontHost = assigned.filter(({ role }) => role !== 'storefront');
    const onlyMainAndShop = assigned.filter(({ role }) => role === 'main' || role === 'storefront');
    const attributeOf = (html: string, pattern: RegExp) => pattern.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? null;
    const canonicalOf = (html: string) => attributeOf(html, /<link rel="canonical" href="([^"]*)">/u);
    const buyAddressOf = (html: string) => attributeOf(html, /<a class="buy" href="([^"]*)"/u);

    it.each([
      ['a dedicated Checkout host', assigned, checkoutOrigin],
      ['the main host that serves the checkout', onlyMainAndShop, memberOrigin],
    ])('renders the sales link on the shop host and opens it on %s', async (_name, assignments, origin) => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...salesLinkInput, assignments: [...assignments] });
      const response = await get(app, hosts.shop, '/offer/bundle?utm_source=mail');
      const html = await response.text();
      const buy = new URL(buyAddressOf(html) ?? '');

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(html).toContain('<h1>Complete bundle</h1>');
      expect(html).toContain('<strong>Both</strong> items');
      expect(html).toContain('PLN\u00a088.50');
      expect(html).toContain(storefrontCopyEn.stockAvailable);
      expect(html).toContain('data-testid="storefront-header"');
      expect(html).not.toMatch(/<script|\sstyle="|\son\w+=|private|draft/iu);
      expect(canonicalOf(html)).toBe(`${storefrontOrigin}/offer/bundle`);
      expect(`${buy.origin}${buy.pathname}`).toBe(`${origin}/offer/bundle`);
      expect([...buy.searchParams]).toEqual([['utm_source', 'mail'], ['return', `${storefrontOrigin}/offer/bundle`]]);
      expect(policyOf(response)).toBe(policyOf(await get(app, hosts.shop, '/')));
    });

    it('keeps the handoff to the checkout on every host that serves it', async () => {
      for (const [assignments, host] of [[assigned, hosts.pay], [withoutStorefrontHost, hosts.pay], [onlyMainAndShop, hosts.main], [[], hosts.main]] as const) {
        const input = { ...salesLinkInput, assignments: [...assignments] };
        const answers = await Promise.all([storefrontApp(storefrontModes[2][1], input).app, storefrontApp(storefrontModes[0][1], input).app].map(async (app) => {
          const response = await get(app, host, '/offer/bundle?utm_source=mail');
          return { ...await answerOf(response), body: (await response.text()).replaceAll(/nonce="[^"]+"/gu, 'nonce=""') };
        }));

        expect(answers[0], host).toEqual(answers[1]);
        expect(answers[0]?.location, host).toBeNull();
        expect(answers[0]?.body, host).not.toContain('storefront-sales-link');
        expect(answers[0]?.body, host).toContain('Complete bundle');
      }
    });

    it('answers the not-found page for an unknown sales link and for one of another workspace', async () => {
      const foreign = { ...bundleLink, id: 'foreign', tenantId: 't-globex', slug: 'foreign' };
      const { app } = storefrontApp(storefrontModes[2][1], { ...salesLinkInput, salesLinks: [bundleLink, foreign] });
      for (const path of ['/offer/missing', '/offer/foreign', '/offer/bundle/extra', '/offer/bundle?currency=EUR']) {
        const response = await get(app, hosts.shop, path);
        const html = await response.text();

        expect(response.status, path).toBe(404);
        expect(html, path).toContain(storefrontCopyEn.notFoundMessage);
        expect(html, path).toContain('<meta name="robots" content="noindex">');
        expect(canonicalOf(html), path).toBeNull();
      }
    });

    it('shows a sold-out sales link without a way to buy it', async () => {
      const stock = createStockRepositoryFake();
      stock.track(acme.id, 'mug', 0);
      const { app } = storefrontApp(storefrontModes[2][1], { ...salesLinkInput, stock: stock.repository });
      const response = await get(app, hosts.shop, '/offer/bundle');
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain('Complete bundle');
      expect(html).toContain(storefrontCopyEn.stockSoldOut);
      expect(buyAddressOf(html)).toBeNull();
      expect(html).not.toContain(`href="${checkoutOrigin}`);
    });

    it('shows the selected variant on the sales-link page and opens the checkout with the same selection', async () => {
      const stock = createStockRepositoryFake();
      stock.track(acme.id, 'green', 0);
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...salesLinkInput,
        products: ['blue', 'red', 'green'].map((id) => offered(id, { variantGroup: 'colour', vatRate: 23 })),
        prices: [oneTimePrice('blue', 4900), oneTimePrice('red', 9900), oneTimePrice('green', 2900)],
        salesLinks: [{ ...bundleLink, productIds: ['blue'] }],
        stock: stock.repository,
      });
      const open = async (query: string) => {
        const html = await (await get(app, hosts.shop, `/offer/bundle${query}`)).text();
        const offer: unknown = await (await get(app, hosts.shop, `/api/public/sales-links/bundle${query}`)).json();
        const { totalCents } = z.object({ data: z.object({ totalCents: z.number() }) }).parse(offer).data;
        expect(html, query).toContain(`<span class="price">${formatDirectSalesLinkMoney('en', totalCents, 'PLN')}</span>`);
        const buy = buyAddressOf(html);
        return { totalCents, variants: buy === null ? null : new URL(buy).searchParams.getAll('variant') };
      };

      expect(await open('')).toEqual({ totalCents: 4900, variants: [] });
      expect(await open('?variant=blue.red')).toEqual({ totalCents: 9900, variants: ['blue.red'] });
      expect(await open('?variant=blue.green')).toEqual({ totalCents: 2900, variants: null });
      expect(await open('?variant=blue.unknown')).toEqual({ totalCents: 4900, variants: [] });
    });

    it('keeps the way to buy and carries no variant when the requested choices are refused as a whole', async () => {
      const stock = createStockRepositoryFake();
      stock.track(acme.id, 'blue', 0);
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...salesLinkInput,
        products: ['blue', 'red', 'green'].map((id) => offered(id, { variantGroup: 'colour', vatRate: 23 })),
        prices: [oneTimePrice('blue', 4900), oneTimePrice('red', 9900), oneTimePrice('green', 2900)],
        salesLinks: [{ ...bundleLink, productIds: ['blue', 'red'] }],
        stock: stock.repository,
      });
      const html = await (await get(app, hosts.shop, '/offer/bundle?variant=blue.red&variant=red.red')).text();

      expect(html).toContain(storefrontCopyEn.stockAvailable);
      expect(html).toContain(`<span class="price">${formatDirectSalesLinkMoney('en', 14_800, 'PLN')}</span>`);
      expect(new URL(buyAddressOf(html) ?? '').searchParams.has('variant')).toBe(false);
    });

    const hostile = '</title></script><script>alert(1)</script>"\'&';
    it('escapes hostile workspace values in the pages and in the sitemap', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...salesLinkInput,
        products: [...salesLinkInput.products, offered('hostile', { title: hostile, slug: `</loc><x>&'"` })],
        salesLinks: [{ ...bundleLink, heading: hostile, description: hostile }],
      });
      for (const path of ['/', '/offer/bundle']) {
        const html = await (await get(app, hosts.shop, path)).text();

        expect(html, path).not.toMatch(/<script/iu);
        expect(html.match(/<\/title>/gu), path).toHaveLength(1);
        expect(html, path).toContain('&lt;/title&gt;&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;');
      }
      const xml = await (await get(app, hosts.shop, '/sitemap.xml')).text();
      expect(xml).toContain('/p/%3C%2Floc%3E%3Cx%3E%26&apos;%22</loc>');
      expect(xml.replaceAll(/<\/?(?:urlset|url|loc)\b[^>]*>|<\?xml[^>]*\?>/gu, '')).not.toMatch(/[<>"']/u);
    });

    it('names the canonical address of the catalogue on the Storefront origin for every host that serves it', async () => {
      const dedicated = storefrontApp(storefrontModes[2][1], shopInput).app;
      const shared = storefrontApp(storefrontModes[2][1], { ...shopInput, assignments: withoutStorefrontHost }).app;
      const crawler = { headers: { host: hosts.shop, 'user-agent': 'Googlebot/2.1' } };

      expect(canonicalOf(await (await get(dedicated, hosts.shop, '/?utm_source=mail')).text())).toBe(`${storefrontOrigin}/`);
      expect(canonicalOf(await (await dedicated.request('http://localhost/', crawler)).text())).toBe(`${storefrontOrigin}/`);
      expect(canonicalOf(await (await get(shared, hosts.main, '/shop')).text())).toBe(`${memberOrigin}/shop`);
    });

    it.each([
      ['its own domain', assigned, storefrontOrigin, '/'],
      ['the main domain', withoutStorefrontHost, memberOrigin, '/shop'],
    ])('names the Storefront origin on pages opened on an alias or platform host when the Storefront has %s', async (_name, assignments, origin, cataloguePath) => {
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...salesLinkInput, assignments: [...assignments], settings: { ...salesLinkInput.settings, logoUrl: '/api/public/assets/logo/acme.png' },
      });
      const openPage = async (host: string, path: string, redirectsLeft: number): Promise<string> => {
        const response = await get(app, host, path);
        const location = response.headers.get('location');
        if (location === null || redirectsLeft === 0) return response.text();
        const next = new URL(location);
        return openPage(next.host, `${next.pathname}${next.search}`, redirectsLeft - 1);
      };
      const propertyOf = (html: string, property: string) => attributeOf(html, new RegExp(`<meta property="${property}" content="([^"]*)">`, 'u'));

      for (const host of [hosts.alias, hosts.platform]) {
        for (const [path, address] of [['/shop', `${origin}${cataloguePath}`], ['/offer/bundle', `${origin}/offer/bundle`]] as const) {
          const html = await openPage(host, path, 2);

          expect(canonicalOf(html), `${host}${path}`).toBe(address);
          expect(propertyOf(html, 'og:url'), `${host}${path}`).toBe(address);
          expect(propertyOf(html, 'og:image'), `${host}${path}`).toBe(`${origin}/api/public/assets/logo/acme.png`);
        }
        const buy = new URL(buyAddressOf(await openPage(host, '/offer/bundle', 2)) ?? '');
        expect(buy.searchParams.get('return'), host).toBe(`${origin}/offer/bundle`);
      }
    });

    const crawlerFile = async (app: Hono<AppVars>, host: string, path: '/robots.txt' | '/sitemap.xml') => {
      const response = await get(app, host, path);
      return { status: response.status, vary: response.headers.get('vary'), cacheControl: response.headers.get('cache-control'), body: await response.text() };
    };
    const addressesOf = (xml: string) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/gu)].map(([, address]) => address);
    const studioRobots = 'User-agent: *\nDisallow: /\n';
    const memberOnlySitemap = [`${memberOrigin}/`];

    it.each(storefrontModes.map(([name, mode]) => [name, mode, mode.builtinStorefront === 'enabled' && mode.storefrontSetting.mode === 'builtin'] as const))(
      'answers robots and the sitemap per host class with %s',
      async (_name, mode, builtin) => {
        const { app } = storefrontApp(mode, salesLinkInput);
        const memberRobots = (await crawlerFile(app, hosts.main, '/robots.txt')).body;
        expect(memberRobots.match(/^Sitemap: .*$/gmu)).toEqual([`Sitemap: ${memberOrigin}/sitemap.xml`]);
        expect(memberRobots).toContain('Allow: /\n');
        for (const kind of hostKinds) {
          const robots = await crawlerFile(app, hosts[kind], '/robots.txt');
          const sitemap = await crawlerFile(app, hosts[kind], '/sitemap.xml');
          const servesShop = builtin && kind === 'shop';

          expect(robots, kind).toEqual({
            status: 200, vary: 'Host, x-tenant', cacheControl: 'public, max-age=300',
            body: kind === 'studio' ? studioRobots : servesShop ? memberRobots.replace(memberOrigin, storefrontOrigin) : memberRobots,
          });
          expect(sitemap, kind).toMatchObject({ status: 200, vary: 'Host, x-tenant', cacheControl: 'public, max-age=300' });
          expect(addressesOf(sitemap.body), kind).toEqual(servesShop
            ? [`${storefrontOrigin}/`, `${storefrontOrigin}/p/poster%20%26%20frame`]
            : memberOnlySitemap);
        }
      },
    );

    it.each([
      ['its own domain', assigned, hosts.shop, '/'],
      ['the main domain', withoutStorefrontHost, hosts.main, '/shop'],
    ] as const)('lets crawlers fetch the preview image of storefront pages when the Storefront has %s', async (_name, assignments, host, cataloguePath) => {
      const cover = '/api/public/assets/product-cover/00000000-0000-4000-8000-000000000001.png';
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...salesLinkInput,
        assignments: [...assignments],
        settings: { ...salesLinkInput.settings, logoUrl: '/api/public/assets/logo/00000000-0000-4000-8000-000000000002.png' },
        products: [...salesLinkInput.products, offered('covered', { coverUrl: cover })],
        salesLinks: [{ ...bundleLink, coverUrl: cover }],
      });
      const robots = (await crawlerFile(app, host, '/robots.txt')).body;
      const imageAt = async (path: string) => previewImageOf(await (await get(app, host, path)).text()).pathname;
      const images = await Promise.all([cataloguePath, '/cart', '/p/covered'].map(imageAt));

      expect(images).toEqual(['/shop/images/logo', '/shop/images/logo', '/shop/images/products/covered/0']);
      for (const image of [...images, cover]) expect(robotsAllows(robots, image), image).toBe(true);
      if (host === hosts.shop) expect(await imageAt('/offer/bundle')).toBe(cover);
    });

    it('lists the storefront at /shop in the sitemap of a host shared with the member area', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...salesLinkInput, assignments: withoutStorefrontHost });

      expect(addressesOf((await crawlerFile(app, hosts.main, '/sitemap.xml')).body)).toEqual([
        `${memberOrigin}/shop`, `${memberOrigin}/p/poster%20%26%20frame`, `${memberOrigin}/`,
      ]);
      expect((await crawlerFile(app, hosts.main, '/robots.txt')).body.match(/^Sitemap: .*$/gmu)).toEqual([`Sitemap: ${memberOrigin}/sitemap.xml`]);
    });

    it('answers robots and the sitemap of a host of no known workspace as a deployment without the storefront', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], salesLinkInput);
      const reference = guardedApp().app;
      for (const path of ['/robots.txt', '/sitemap.xml'] as const) {
        const answer = await crawlerFile(app, 'unknown.example.org', path);

        expect(answer).toEqual(await crawlerFile(reference, 'unknown.example.org', path));
        expect(answer.body).not.toContain(storefrontOrigin);
      }
    });

    it('keeps the storefront addresses and leaves out the rest above 50,000 sitemap addresses', async () => {
      const course: Course = {
        id: 'course', tenantId: acme.id, name: 'Course', description: '', imageUrl: null, moduleOrder: [], publiclyVisible: true, legacyId: null,
        createdAt: '1998-07-12T00:00:00.000Z', archivedAt: null,
      };
      const { app } = guardedApp({ ...salesLinkInput, ...storefrontModes[2][1], assignments: withoutStorefrontHost }, (appDeps) => buildApp({
        ...appDeps,
        courses: { ...appDeps.courses, list: async () => Array.from({ length: 50_000 }, (_, index) => ({ ...course, id: `course-${index}` })) },
      }));
      const addresses = addressesOf((await crawlerFile(app, hosts.main, '/sitemap.xml')).body);

      expect(addresses).toHaveLength(50_000);
      expect(addresses.slice(0, 3)).toEqual([`${memberOrigin}/shop`, `${memberOrigin}/p/poster%20%26%20frame`, `${memberOrigin}/`]);
      expect(addresses.at(-1)).toBe(`${memberOrigin}/my/courses/course-49996`);
    });

    it('renders no catalogue for a host of no known workspace', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], shopInput);
      const reference = guardedApp().app;
      for (const path of ['/', '/shop', '/brand.css']) {
        const answer = await answerOf(await get(app, 'unknown.example.org', path));

        expect(answer, path).toEqual(await answerOf(await get(reference, 'unknown.example.org', path)));
        expect(JSON.stringify(answer), path).not.toContain('storefront-');
      }
    });

    const storedFile = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90.png';
    const storedCover = `/api/public/assets/product-cover/${storedFile}`;
    const imageBytes = (mark: number) => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, mark);
    const imageInput = () => {
      const files = createObjectStorageFake();
      const store = (key: string, bytes: Uint8Array) => files.objects.set(key, { bytes, contentType: 'image/png' });
      store(`image-assets/${acme.id}/product-cover/${storedFile}`, imageBytes(1));
      store(`image-assets/${acme.id}/logo/${storedFile}`, imageBytes(2));
      store(`image-assets/${acme.id}/favicon/${storedFile}`, imageBytes(3));
      store(`image-assets/${acme.id}/lesson-cover/${storedFile}`, imageBytes(4));
      store(`image-assets/t-globex/product-cover/${storedFile}`, imageBytes(5));
      store('lesson-attachments/private.png', imageBytes(6));
      return {
        files,
        settings: { ...brandedSettings, logoUrl: `/api/public/assets/logo/${storedFile}`, logoDarkUrl: null, faviconUrl: `/api/public/assets/favicon/${storedFile}` },
        products: [
          offered('poster', { coverUrl: storedCover }),
          offered('draft', { published: false, coverUrl: storedCover }),
          offered('unlisted', { visibility: 'unlisted', coverUrl: storedCover }),
          offered('links-only', { salesChannel: 'sales_links_only', coverUrl: storedCover }),
          offered('lesson-cover', { coverUrl: `/api/public/assets/lesson-cover/${storedFile}` }),
          offered('logo-file', { coverUrl: `/api/public/assets/logo/${storedFile}` }),
          offered('attachment', { coverUrl: '/api/public/assets/product-cover/../../../../lesson-attachments/private.png' }),
          offered('elsewhere', { coverUrl: `https://cdn.example.org${storedCover}` }),
          offered('without-cover'),
          offered('foreign', { tenantId: 't-globex', coverUrl: storedCover }),
        ],
      } satisfies Parameters<typeof guardedApp>[0];
    };

    it.each([
      ['/shop/images/products/poster', 1],
      ['/shop/images/logo', 2],
      ['/shop/images/favicon', 3],
    ])('answers the stored image at %s from the request host, inert and without a cookie', async (path, mark) => {
      const { app } = storefrontApp(storefrontModes[2][1], imageInput());
      const init = { headers: { host: hosts.shop, cookie: 'better-auth.session_token=session-one; together_impersonation=one' } };
      const response = await app.request(`http://localhost${path}`, init);
      const head = await app.request(`http://localhost${path}`, { ...init, method: 'HEAD' });

      for (const answer of [response, head]) {
        expect(answer.status).toBe(200);
        expect(answer.headers.get('content-type')).toBe('image/png');
        expect(answer.headers.get('content-length')).toBe('9');
        expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
        expect(answer.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
        expect(answer.headers.get('cache-control')).toBe('public, max-age=30');
        expect(answer.headers.get('vary')).toBe('Host, x-tenant');
        expect(answer.headers.get('set-cookie')).toBeNull();
      }
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(imageBytes(mark));
      expect((await head.arrayBuffer()).byteLength).toBe(0);
    });

    it('answers a matching conditional image request with 304 that keeps the image policy', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], imageInput());
      const path = '/shop/images/products/poster';
      const etag = (await get(app, hosts.shop, path)).headers.get('etag') ?? '';
      for (const method of ['GET', 'HEAD']) {
        const answer = await app.request(`http://localhost${path}`, { method, headers: { host: hosts.shop, 'if-none-match': etag } });

        expect(answer.status, method).toBe(304);
        expect(answer.headers.get('etag'), method).toBe(etag);
        expect(answer.headers.get('content-security-policy'), method).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
        expect(answer.headers.get('cache-control'), method).toBe('public, max-age=30');
        expect(answer.headers.get('vary'), method).toBe('Host, x-tenant');
      }
    });

    it('limits image requests per client address before it reads the product or the file', async () => {
      const input = imageInput();
      const { app, base } = storefrontApp(storefrontModes[2][1], input);
      const { limit } = base.publicRateLimitPolicies.checkoutStatusPerIp;
      const claim = vi.spyOn(base.rateLimitBuckets, 'claim').mockResolvedValue(false);
      const productRead = vi.spyOn(base.products, 'findById');
      for (const method of ['GET', 'HEAD']) {
        const response = await app.request('http://localhost/shop/images/products/poster', { method, headers: { host: hosts.shop } });

        expect(response.status, method).toBe(429);
        expect(Number(response.headers.get('retry-after')), method).toBeGreaterThan(0);
        expect(response.headers.get('cache-control'), method).toBe('no-store');
      }
      expect(claim).toHaveBeenCalledTimes(2);
      for (const [claimed] of claim.mock.calls) expect(claimed).toMatchObject({ scope: 'storefront-image:ip', key: 'unattributed', limit });
      expect(productRead).not.toHaveBeenCalled();
      expect(input.files.calls).toEqual([]);
      expect((await get(app, hosts.shop, '/')).status).toBe(200);
    });

    it('counts the image requests of each trusted client address on its own', async () => {
      const { app, base } = storefrontApp(storefrontModes[2][1], { ...imageInput(), authTrustedProxyHeader: 'x-test-client-ip' });
      const spent = new Map<string, number>();
      vi.spyOn(base.rateLimitBuckets, 'claim').mockImplementation(async ({ scope, key }) => {
        const count = (spent.get(`${scope} ${key}`) ?? 0) + 1;
        spent.set(`${scope} ${key}`, count);
        return count <= 2;
      });
      const statuses: number[] = [];
      for (const address of ['192.0.2.1', '192.0.2.1', '192.0.2.1', '192.0.2.2', '192.0.2.2', '192.0.2.2', '192.0.2.1']) {
        const headers = { host: hosts.shop, 'x-test-client-ip': address };
        statuses.push((await app.request('http://localhost/shop/images/products/poster', { headers })).status);
      }

      expect(statuses).toEqual([200, 200, 429, 200, 200, 429, 429]);
      expect([...spent]).toEqual([['storefront-image:ip 192.0.2.1', 4], ['storefront-image:ip 192.0.2.2', 3]]);
    });

    it('keeps every answer under the image prefix that is not an image read when the image request limit is spent', async () => {
      const rows = [storedRow('r-legacy', '/shop/images/legacy'), storedRow('r-logo', '/shop/images/logo')];
      const cases = [
        [storefrontModes[2][1], hosts.shop, '/shop/images/legacy?utm_source=mail', 302, '/my/products?utm_source=mail'],
        [storefrontModes[2][1], hosts.shop, '/shop/images/logo', 302, '/my/products'],
        [storefrontModes[1][1], hosts.shop, '/shop/images/legacy', 302, '/my/products'],
        [storefrontModes[2][1], hosts.main, '/shop/images/favicon', 302, `${storefrontOrigin}/shop/images/favicon`],
        [storefrontModes[2][1], hosts.shop, '/shop/images/unknown', 404, null],
        [storefrontModes[2][1], hosts.shop, '/shop/images/products/%00', 404, null],
        [storefrontModes[1][1], hosts.shop, '/shop/images/favicon', 404, null],
      ] as const;
      for (const [mode, host, path, status, location] of cases) {
        const { app, base } = storefrontApp(mode, { ...imageInput(), rows });
        const available = await answerOf(await get(app, host, path));
        vi.spyOn(base.rateLimitBuckets, 'claim').mockImplementation(async ({ scope }) => scope !== 'storefront-image:ip');

        expect(available, `${host} ${path}`).toMatchObject({ status, location });
        expect(await answerOf(await get(app, host, path)), `${host} ${path}`).toEqual(available);
      }
      const { app, base } = storefrontApp(storefrontModes[2][1], { ...imageInput(), rows });
      vi.spyOn(base.rateLimitBuckets, 'claim').mockImplementation(async ({ scope }) => scope !== 'storefront-image:ip');
      for (const path of ['favicon', 'products/missing', `products/${'a'.repeat(201)}`, `products/${'a'.repeat(2000)}/0`]) {
        const limited = await get(app, hosts.shop, `/shop/images/${path}`);

        expect(limited.status, path).toBe(429);
        expect(Number(limited.headers.get('retry-after')), path).toBeGreaterThan(0);
      }
    });

    it('spends no image request limit while the deployment switch is off', async () => {
      const { app, base } = storefrontApp(storefrontModes[0][1], imageInput());
      const claim = vi.spyOn(base.rateLimitBuckets, 'claim').mockResolvedValue(false);

      expect((await get(app, hosts.shop, '/shop/images/products/poster')).status).toBe(404);
      expect(claim).not.toHaveBeenCalled();
    });

    it('answers the stored dark logo from the workspace settings', async () => {
      const input = imageInput();
      const settings = { ...input.settings, logoDarkUrl: `/api/public/assets/logo/${storedFile}` };
      const { app, base } = storefrontApp(storefrontModes[2][1], { ...input, settings });
      const settingsReads = vi.spyOn(base.tenants, 'findSettings');
      const response = await get(app, hosts.shop, '/shop/images/logo-dark');

      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(imageBytes(2));
      expect(settingsReads).toHaveBeenCalledWith(acme.id);
    });

    it.each([
      'products/draft', 'products/unlisted', 'products/links-only', 'products/foreign', 'products/unknown', 'products/lesson-cover',
      'products/logo-file', 'products/attachment', 'products/elsewhere', 'products/without-cover', 'products/', 'logo-dark',
      `products/${storedFile}`, `product-cover/${storedFile}`, 'lesson-attachments/private.png',
    ])('answers the not-found page for /shop/images/%s without reading a file', async (path) => {
      const input = imageInput();
      const response = await get(storefrontApp(storefrontModes[2][1], input).app, hosts.shop, `/shop/images/${path}`);

      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toContain(storefrontCopyEn.notFoundTitle);
      expect(input.files.calls).toEqual([]);
    });

    it('refuses an image path that climbs out of its root without reading a file', async () => {
      const input = imageInput();
      const { app } = storefrontApp(storefrontModes[2][1], input);
      for (const path of ['products/..%2F..%2Flesson-attachments%2Fprivate.png', 'products/%252E%252E%252Flogo']) {
        expect((await get(app, hosts.shop, `/shop/images/${path}`)).status, path).toBe(404);
      }
      expect(input.files.calls).toEqual([]);
    });

    it('answers a stored image only for GET and HEAD, on a host that serves the storefront while it is on', async () => {
      const path = '/shop/images/products/poster';
      const reference = guardedApp().app;
      for (const [name, mode] of storefrontModes.slice(0, 2)) {
        const input = imageInput();
        const { app } = storefrontApp(mode, input);
        for (const kind of hostKinds) {
          expect(await answerOf(await get(app, hosts[kind], path)), `${name} ${kind}`).toEqual(await answerOf(await get(reference, hosts[kind], path)));
        }
        expect(input.files.calls).toEqual([]);
      }
      const input = imageInput();
      const { app } = storefrontApp(storefrontModes[2][1], input);
      expect((await get(app, hosts.main, path)).headers.get('location')).toBe(`${storefrontOrigin}${path}`);
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const response = await app.request(`http://localhost${path}`, { method, headers: { host: hosts.shop, origin: storefrontOrigin } });
        expect(response.status, method).toBe(404);
      }
      expect(input.files.calls).toEqual([]);
    });

    it('references stored images by their storefront paths', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], imageInput());
      const html = await (await get(app, hosts.shop, '/')).text();

      expect(referencedAddresses(html).filter(({ tag, value }) => tag !== 'a' && value !== '/brand.css')).toEqual([
        { tag: 'link', name: 'href', value: `${storefrontOrigin}/` },
        { tag: 'link', name: 'href', value: '/shop/images/favicon' },
        { tag: 'img', name: 'src', value: '/shop/images/logo' },
        { tag: 'img', name: 'src', value: '/shop/images/products/poster' },
        { tag: 'img', name: 'src', value: `/api/public/assets/lesson-cover/${storedFile}` },
        { tag: 'img', name: 'src', value: '/lesson-attachments/private.png' },
      ]);
    });

    const posterSmallId = '6c1f7b4f-3d52-4e9b-8a28-4f7e3c8d9ba1';
    const posterLargeId = '7d2a8c5a-4e63-4fac-9b39-5a8f4d9eacb2';
    const productInput = () => {
      const stock = createStockRepositoryFake();
      stock.track(acme.id, posterSmallId, 3, 5);
      stock.track(acme.id, posterLargeId, 0);
      const files = createObjectStorageFake();
      const store = (key: string, mark: number) => files.objects.set(key, { bytes: imageBytes(mark), contentType: 'image/png' });
      store(`image-assets/${acme.id}/product-cover/${storedFile}`, 1);
      store(`image-assets/${acme.id}/product-image/${storedFile}`, 7);
      store(`image-assets/t-globex/product-image/${storedFile}`, 8);
      const gallery = [{ url: `/api/public/assets/product-image/${storedFile}`, alt: 'Side view' }, { url: 'https://cdn.example.org/private.png', alt: 'Elsewhere' }];
      return {
        files,
        stock: stock.repository,
        settings: shopInput.settings,
        prices: [oneTimePrice(posterSmallId, 4900), oneTimePrice(posterLargeId, 6900)],
        products: [
          offered(posterSmallId, { type: 'physical', vatRate: 23, slug: 'poster', title: 'Poster', description: '<p>Heavy paper</p>', variantGroup: 'poster', variantLabel: 'Small', coverUrl: storedCover, images: gallery, legacyId: 'private-legacy' }),
          offered(posterLargeId, { type: 'physical', vatRate: 23, slug: 'poster-large', title: 'Large poster', variantGroup: 'poster', variantLabel: 'Large', coverUrl: '/large.png' }),
          ...(['draft', 'links-only', 'foreign'] as const).map((slug) => offered(`${slug}-id`, {
            slug, images: gallery,
            ...(slug === 'draft' ? { published: false } : slug === 'links-only' ? { salesChannel: 'sales_links_only' } : { tenantId: 't-globex' }),
          })),
        ],
      } satisfies Parameters<typeof guardedApp>[0];
    };

    it('renders the product page with one script and its structured data under the unchanged storefront policy, no cookie and no third-party address', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const response = await app.request('http://localhost/p/poster', { headers: { host: hosts.shop, cookie: 'better-auth.session_token=session-one' } });
      const html = await response.text();
      const nonce = scriptNonce(parseCsp(response)).slice("'nonce-".length, -1);
      const withoutNonce = (answer: Response) => policyOf(answer)?.replaceAll(/'nonce-[^']+'/gu, "'nonce'");

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, max-age=30');
      expect(response.headers.get('vary')).toBe('Host, x-tenant');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(withoutNonce(response)).toBe(withoutNonce(await get(app, hosts.shop, '/')));
      expect(htmlScripts(html).map(({ attributes }) => attributes)).toEqual([{ type: 'application/ld+json', nonce }, { nonce }]);
      expect(html).not.toMatch(/<[^>]*\s(?:style|on\w+)=/iu);
      expect(html).not.toMatch(/private|cdn\.example/iu);
      for (const { tag, name, value } of referencedAddresses(html)) {
        const { origin } = new URL(value, storefrontOrigin);
        if (tag !== 'a') expect(origin, `${tag} ${name} ${value}`).toBe(storefrontOrigin);
      }
    });

    it.each(['/', '/p/poster'])('gives every request for the unchanged page %s its own nonce and lets no shared cache store the answer', async (path) => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const answers = [await get(app, hosts.shop, path), await get(app, hosts.shop, path)];
      const nonces = answers.map((answer) => scriptNonce(parseCsp(answer)).slice("'nonce-".length, -1));
      const pages = await Promise.all(answers.map((answer) => answer.text()));

      expect(new Set(nonces).size).toBe(2);
      expect(new Set(pages.map((html, index) => html.replaceAll(nonces[index] ?? '', ''))).size).toBe(1);
      for (const [index, answer] of answers.entries()) {
        const cacheDirectives = (answer.headers.get('cache-control') ?? '').split(',').map((directive) => directive.trim());

        expect(answer.status).toBe(200);
        expect(pages[index]).toContain(`nonce="${nonces[index] ?? ''}"`);
        expect(cacheDirectives).toContain('private');
        expect(cacheDirectives.filter((directive) => /^(?:public|s-maxage)\b/u.test(directive))).toEqual([]);
        for (const name of ['surrogate-control', 'cdn-cache-control', 'vercel-cdn-cache-control']) expect(answer.headers.get(name), name).toBeNull();
      }
    });

    it.each(['/', '/p/poster'])('confirms a held copy of %s without a new policy, only for the host it was served on', async (path) => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...productInput(), assignments: assigned.filter(({ role }) => role !== 'storefront') });
      const dedicated = storefrontApp(storefrontModes[2][1], productInput()).app;
      const conditional = (target: typeof app, host: string, etag: string, headers: Record<string, string> = {}) =>
        target.request(`http://localhost${path}`, { headers: { host, 'if-none-match': etag, ...headers } });
      const served = await get(dedicated, hosts.shop, path);
      const etag = served.headers.get('etag') ?? '';
      const confirmed = await conditional(dedicated, hosts.shop, etag);

      expect(served.headers.get('content-security-policy')).not.toBeNull();
      expect(etag).toContain(acme.id);
      expect(confirmed.status).toBe(304);
      expect(confirmed.headers.get('etag')).toBe(etag);
      expect(confirmed.headers.get('cache-control')).toBe('private, max-age=30');
      expect(confirmed.headers.get('vary')).toBe('Host, x-tenant');
      expect(confirmed.headers.get('content-security-policy')).toBeNull();
      expect((await conditional(app, hosts.main, etag)).status).toBe(200);
      const throughHeader = await conditional(dedicated, 'localhost', etag, { 'x-tenant': acme.slug });
      expect(throughHeader.status).not.toBe(304);
      expect(await throughHeader.text()).not.toContain('Poster');
    });

    it('describes a product with the values the public offer answers for its slug, an unlisted one too', async () => {
      const input = productInput();
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...input, products: [...input.products, offered('unlisted-id', { slug: 'unlisted', title: 'Unlisted poster', visibility: 'unlisted' })],
      });
      const listed = addressesOf((await crawlerFile(app, hosts.shop, '/sitemap.xml')).body);

      for (const slug of ['poster', 'poster-large', 'unlisted']) {
        const body: unknown = await (await get(app, hosts.shop, `${API_PATHS.publicOffer}?productRef=${slug}`)).json();
        const offer = z.object({ data: publicOfferOutputSchema }).parse(body).data.products.find((candidate) => candidate.slug === slug);
        const html = await (await get(app, hosts.shop, `/p/${slug}`)).text();
        const url = `${storefrontOrigin}/p/${slug}`;

        expect(canonicalOf(html), slug).toBe(url);
        expect(html, slug).not.toContain('noindex');
        expect(htmlStructuredData(html), slug).toMatchObject({
          '@type': 'Product', name: offer?.title, url,
          offers: {
            url, price: ((offer?.prices[0]?.amountCents ?? offer?.priceCents ?? 0) / 100).toFixed(2), priceCurrency: offer?.currency,
            availability: `https://schema.org/${offer?.stock.soldOut === true ? 'OutOfStock' : 'InStock'}`,
          },
        });
      }
      const storefrontPaths = ['/', '/p/poster', '/p/poster-large'];
      expect(listed).toEqual(storefrontPaths.map((path) => `${storefrontOrigin}${path}`));
      for (const path of storefrontPaths) expect((await get(app, hosts.shop, path)).status, path).toBe(200);
    });

    it('keeps a hostile product inside the structured data and the tags of its page', async () => {
      const description = '<p>&lt;/script&gt;&lt;!--&lt;script&gt;alert(1)&lt;/script&gt;"</p>';
      const input = productInput();
      const { app } = storefrontApp(storefrontModes[2][1], {
        ...input, products: [offered('hostile-id', { slug: 'hostile', title: `${hostile}<!--`, description })],
      });
      const html = await (await get(app, hosts.shop, '/p/hostile')).text();

      expect(htmlStructuredData(html)).toMatchObject({ name: `${hostile}<!--`, description: '</script><!--<script>alert(1)</script>"' });
      expect(html.match(/<script/giu)).toHaveLength(2);
      expect(html.match(/<\/script/giu)).toHaveLength(2);
      expect(html.match(/<\/title>/giu)).toHaveLength(1);
      expect(html).not.toContain('<!--');
    });

    it('shows each variant at its own address with its own price, image and availability', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const small = await (await get(app, hosts.shop, '/p/poster')).text();
      const large = await (await get(app, hosts.shop, '/p/poster-large')).text();

      expect(small).toContain('data-testid="storefront-product-price">PLN\u00a049</p>');
      expect(small).toContain(`<img src="/shop/images/products/${posterSmallId}/0"`);
      expect(small).toContain('<a href="/p/poster-large" data-variant class="sold-out">Large · Sold out</a>');
      expect(small).toContain('max="3"');
      expect(large).toContain('data-testid="storefront-product-price">PLN\u00a069</p>');
      expect(large).toContain('<img src="/large.png"');
      expect(large).toContain('data-testid="storefront-product-sold-out"');
      expect(large).not.toMatch(/<(?:form|input|button)\b/u);
    });

    it.each([
      ['/p/poster?quantity=1&buy=1', `/checkout/${posterSmallId}`],
      ['/p/poster?quantity=2&buy=1', HOSTED_CART_PATH],
    ])('hands %s to a Checkout document with a return address the workspace accepts', async (path, checkoutPath) => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const response = await get(app, hosts.shop, path);
      const location = new URL(response.headers.get('location') ?? '');
      const body: unknown = await (await get(app, hosts.pay, API_PATHS.publicPaymentConfig)).json();
      const { checkoutReturnOrigins } = z.object({ data: publicPaymentConfigOutputSchema }).parse(body).data;

      expect(response.status).toBe(302);
      expect(`${location.origin}${location.pathname}`).toBe(`${checkoutOrigin}${checkoutPath}`);
      expect((await get(app, hosts.pay, `${location.pathname}${location.search}`)).status).toBe(200);
      expect(resolveHostedCheckoutReturnUrl(location.searchParams.get(CHECKOUT_RETURN_PARAM), checkoutReturnOrigins)).toBe(`${storefrontOrigin}/p/poster`);
    });

    it('serves the cart in the shell with one script the unchanged storefront policy allows, no cookie and the checkout as its only other origin', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const response = await app.request(`http://localhost/cart?lines=${posterSmallId}.2`, { headers: { host: hosts.shop, cookie: 'better-auth.session_token=session-one' } });
      const html = await response.text();
      const nonce = scriptNonce(parseCsp(response));
      const withoutNonce = (answer: Response) => policyOf(answer)?.replaceAll(/'nonce-[^']+'/gu, "'nonce'");
      const elsewhere = referencedAddresses(html).map(({ value }) => new URL(value, storefrontOrigin))
        .filter(({ origin }) => origin !== storefrontOrigin && !linkedAddresses.some((linked) => linked.startsWith(origin)));

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('vary')).toBeNull();
      expect(response.headers.get('etag')).toBeNull();
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(withoutNonce(response)).toBe(withoutNonce(await get(app, hosts.shop, '/')));
      expect([...html.matchAll(/<script\b[^>]*>/giu)].map(([tag]) => tag)).toEqual([`<script nonce="${nonce.slice("'nonce-".length, -1)}">`]);
      expect(html).not.toMatch(/<[^>]*\s(?:style|on\w+)=/iu);
      expect(html).not.toMatch(/private|cdn\.example/iu);
      expect(elsewhere.map(({ origin, pathname }) => `${origin}${pathname}`)).toEqual([`${checkoutOrigin}${HOSTED_CART_PATH}`]);
    });

    it('hands the cart to a Checkout document with a return address the workspace accepts', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const html = await (await get(app, hosts.shop, `/cart?lines=${posterSmallId}.2`)).text();
      const handoff = new URL(/href="([^"]+)" data-cart-checkout/u.exec(html)?.[1]?.replaceAll('&amp;', '&') ?? '');
      const body: unknown = await (await get(app, hosts.pay, API_PATHS.publicPaymentConfig)).json();
      const { checkoutReturnOrigins } = z.object({ data: publicPaymentConfigOutputSchema }).parse(body).data;

      expect((await get(app, hosts.pay, `${handoff.pathname}${handoff.search}`)).status).toBe(200);
      expect(resolveHostedCheckoutReturnUrl(handoff.searchParams.get(CHECKOUT_RETURN_PARAM), checkoutReturnOrigins)).toBe(`${storefrontOrigin}/cart?handoff=${/data-cart-handoff="([^"]+)"/u.exec(html)?.[1] ?? ''}`);
    });

    interface BuyerWindow { Event: typeof Event; MouseEvent: typeof MouseEvent; document: Document; location: Location; localStorage: Storage; sessionStorage: Storage; close(): void }
    type Edge = (url: URL) => { host: string } | { location: string };
    const buyerBrowser = async (app: Hono<AppVars>, edge: Edge = ({ host }) => ({ host }), prepare: (window: BuyerWindow) => void = () => undefined) => {
      const { JSDOM, VirtualConsole } = await vi.importActual<{
        JSDOM: new (html: string, options: object) => { window: BuyerWindow };
        VirtualConsole: new () => object;
      }>('jsdom');
      const stored = new Map<string, Record<string, string>>();
      const moves: string[] = [];
      const request = async (url: URL) => {
        const forwarded = edge(url);
        return 'location' in forwarded
          ? new Response(null, { status: 302, headers: { location: forwarded.location } })
          : app.request(`http://localhost${url.pathname}${url.search}`, { headers: { host: forwarded.host } });
      };
      const load = async (address: string, tab: Map<string, Record<string, string>>) => {
        let url = new URL(address);
        let response = await request(url);
        for (let hops = 0; response.status === 302 && hops < 5; hops += 1) {
          const { hash } = url;
          url = new URL(response.headers.get('location') ?? '', url);
          if (url.hash === '') url.hash = hash;
          response = await request(url);
        }
        expect(response.status).toBe(200);
        const { origin } = url;
        let movedTo: string | null = null;
        // jsdom does not implement navigation.
        const html = (await response.text()).replaceAll('location.replace(', 'moveTo(');
        const { window } = new JSDOM(html, {
          url: url.href,
          runScripts: 'dangerously',
          virtualConsole: new VirtualConsole(),
          beforeParse: (created: BuyerWindow) => {
            for (const [key, value] of Object.entries(stored.get(origin) ?? {})) created.localStorage.setItem(key, value);
            for (const [key, value] of Object.entries(tab.get(origin) ?? {})) created.sessionStorage.setItem(key, value);
            prepare(created);
            Object.assign(created, {
              fetch: (path: string) => request(new URL(path, url)),
              moveTo: (target: string) => { movedTo = target; },
            });
          },
        });
        const leave = () => {
          stored.set(origin, { ...window.localStorage });
          tab.set(origin, { ...window.sessionStorage });
          window.close();
        };
        return { window, leave, movedTo: () => movedTo };
      };
      const open = async (address: string, tab = new Map<string, Record<string, string>>()) => {
        let page = await load(address, tab);
        for (let target = page.movedTo(); target !== null; target = page.movedTo()) {
          page.leave();
          moves.push(target);
          if (moves.length > 20) throw new Error(`The page keeps moving to ${target}`);
          page = await load(target, tab);
        }
        const { window, leave } = page;
        const shown = (selector: string) => vi.waitFor(() => {
          const found = window.document.querySelector<HTMLElement>(selector);
          if (found === null) throw new Error(`No ${selector} at ${window.location.href}`);
          return found;
        }, { timeout: 10_000 });
        const click = async (selector: string) => {
          const control = await shown(selector);
          control.click();
          return control;
        };
        return { window, leave, shown, click };
      };
      const addPosters = async (origin: string, quantity: number) => {
        const page = await open(`${origin}/p/poster`);
        const field = await page.shown('input[name="quantity"]');
        field.setAttribute('value', String(quantity));
        await page.click('[data-cart-add]');
        page.leave();
      };
      const openCheckout = async (origin: string): Promise<string> => {
        const page = await open(`${origin}/cart`);
        const link = await page.click('[data-cart-checkout][href]');
        const handoff = new URL(link.getAttribute('href') ?? '');
        await vi.waitFor(() => { expect(page.window.localStorage.getItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY)).toBe(link.dataset.cartHandoff); }, { timeout: 10_000 });
        page.leave();
        const body: unknown = await (await get(app, hosts.pay, API_PATHS.publicPaymentConfig)).json();
        const { checkoutReturnOrigins } = z.object({ data: publicPaymentConfigOutputSchema }).parse(body).data;
        return resolveHostedCheckoutReturnUrl(handoff.searchParams.get(CHECKOUT_RETURN_PARAM), checkoutReturnOrigins) ?? '';
      };
      const returnPaid = async (returnAddress: string) => {
        const page = await open(checkoutReturnLink(returnAddress, { checkoutRef: 'ref-1', status: 'paid' }) ?? '');
        await page.shown('[data-storefront-cart]:not([hidden])');
        const notice = page.window.document.querySelector<HTMLElement>('[data-cart-notice]');
        const answer = { address: page.window.location.href, message: notice?.hidden === false ? notice.textContent : null };
        page.leave();
        return answer;
      };
      const pieces = (origin: string): number =>
        readStoredStorefrontCart(stored.get(origin)?.[STOREFRONT_CART_STORAGE_KEY] ?? null).reduce((sum, line) => sum + line.quantity, 0);
      return { open, stored, moves, addPosters, openCheckout, returnPaid, pieces };
    };
    const withoutStorefrontAssignment = () => ({ ...productInput(), assignments: assigned.filter(({ role }) => role !== 'storefront') });
    const paidCheckout = () => {
      const sessionId = 'cs_live_paid123';
      const paidAt = '2026-10-01T12:00:00.000Z';
      const order: Order = {
        id: 'order-cart', tenantId: acme.id, memberId: 'member-cart', productId: posterSmallId, priceId: null, kind: 'one_time', status: 'paid',
        mode: 'live', amountCents: 4900, currency: 'EUR', provider: 'stripe', providerObjectIds: { checkoutSession: sessionId },
        couponId: null, discountCents: 0, createdAt: paidAt,
      };
      const findByProviderSession = vi.fn<NonNullable<AppDeps['checkoutSnapshots']>['findByProviderSession']>(async () => null);
      const checkoutSnapshots: NonNullable<AppDeps['checkoutSnapshots']> = {
        markProviderPending: async () => undefined, create: async () => undefined, attachProviderSession: async () => undefined,
        findById: async () => null, findByProviderSession,
      };
      const readStatus = async ({ app, base }: Pick<ReturnType<typeof guardedApp>, 'app' | 'base'>, returnUrl: string) => {
        vi.spyOn(base.paymentRefunds, 'findOrderByProviderObjectIds').mockResolvedValue(order);
        findByProviderSession.mockResolvedValue({
          id: 'ref-1', tenantId: acme.id, salesLinkId: null, providerSessionId: sessionId, mode: 'live', returnUrl, currency: 'EUR', createdAt: paidAt, lines: [],
        });
        const body: unknown = await (await get(app, hosts.pay, `${API_PATHS.publicCheckoutSessionStatus}?session_id=${sessionId}`)).json();
        return z.object({ data: publicCheckoutSessionStatusOutputSchema }).parse(body).data;
      };
      return { checkoutSnapshots, readStatus };
    };
    const mainOrigin = `https://${hosts.main}`;
    const aliasOrigin = `https://${hosts.alias}`;

    it.each(['main', 'alias', 'platform'] as const)('empties the cart a buyer paid on the %s host of a workspace without a Storefront assignment, and no other', async (kind) => {
      const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
      const buyer = await buyerBrowser(app);
      const cartOrigin = kind === 'platform' ? `http://${hosts.platform}` : `https://${hosts[kind]}`;
      const otherOrigin = kind === 'main' ? aliasOrigin : mainOrigin;

      await buyer.addPosters(otherOrigin, 1);
      await buyer.openCheckout(otherOrigin);
      await buyer.addPosters(cartOrigin, 2);
      const returnAddress = await buyer.openCheckout(cartOrigin);
      const other = buyer.stored.get(otherOrigin);
      expect([buyer.pieces(otherOrigin), buyer.pieces(cartOrigin)]).toEqual([1, 2]);
      expect(Object.keys(other ?? {}).sort()).toEqual([STOREFRONT_CART_STORAGE_KEY, STOREFRONT_CART_HANDOFF_STORAGE_KEY]);

      expect(await buyer.returnPaid(returnAddress)).toEqual({ address: `${cartOrigin}/cart`, message: storefrontCopyEn.cartPaid });
      expect(buyer.stored.get(cartOrigin)).toEqual({});
      expect(buyer.stored.get(otherOrigin)).toEqual(other);
      expect(buyer.moves).toEqual([]);
    });

    it.each([
      ['a trailing dot', `${aliasOrigin}.`],
      ['another port', `${aliasOrigin}:8443`],
      ['another scheme', `http://${hosts.alias}`],
    ])('empties the paid cart and keeps the unpaid one when the buyer shopped at an alias written with %s', async (_, otherSpelling) => {
      const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
      const buyer = await buyerBrowser(app);

      await buyer.addPosters(mainOrigin, 1);
      await buyer.openCheckout(mainOrigin);
      await buyer.addPosters(otherSpelling, 2);
      const returnAddress = await buyer.openCheckout(otherSpelling);
      await buyer.returnPaid(returnAddress);

      expect({ unpaid: buyer.pieces(mainOrigin), paid: buyer.pieces(aliasOrigin) + buyer.pieces(otherSpelling) }).toEqual({ unpaid: 1, paid: 0 });
      expect(buyer.stored.get(otherSpelling)).toEqual({});
    });

    it.each([
      ['an alias and its spelling with a trailing dot', withoutStorefrontAssignment, aliasOrigin, `${aliasOrigin}.`],
      ['an alias and another port of it', withoutStorefrontAssignment, aliasOrigin, `${aliasOrigin}:8443`],
      ['the assigned Storefront domain and its spelling with a trailing dot', productInput, storefrontOrigin, `${storefrontOrigin}.`],
      ['the assigned Storefront domain and another port of it', productInput, storefrontOrigin, `${storefrontOrigin}:8443`],
    ])('keeps one cart for %s, so that paying for it leaves nothing behind', async (_, input, storedSpelling, otherSpelling) => {
      const { app } = storefrontApp(storefrontModes[2][1], input());
      const buyer = await buyerBrowser(app);

      await buyer.addPosters(storedSpelling, 1);
      await buyer.openCheckout(storedSpelling);
      await buyer.addPosters(otherSpelling, 2);
      const returnAddress = await buyer.openCheckout(otherSpelling);
      const beforePayment = [buyer.pieces(storedSpelling), buyer.pieces(otherSpelling)];
      await buyer.returnPaid(returnAddress);

      expect([buyer.pieces(storedSpelling), buyer.pieces(otherSpelling)]).toEqual([0, 0]);
      expect(beforePayment).toEqual([3, 0]);
      expect(buyer.moves).toEqual([`${storedSpelling}/p/poster#cart-origin`, `${storedSpelling}/cart#cart-origin`]);
    });

    describe('a quantity typed while the cart is being refreshed', () => {
      const typingBuyer = async () => {
        const input = withoutStorefrontAssignment();
        const stock = createStockRepositoryFake();
        stock.track(acme.id, posterSmallId, 5, 5);
        stock.track(acme.id, posterLargeId, 5, 5);
        const { app } = storefrontApp(storefrontModes[2][1], { ...input, stock: stock.repository });
        const buyer = await buyerBrowser(app);
        buyer.stored.set(mainOrigin, { [STOREFRONT_CART_STORAGE_KEY]: storedStorefrontCart([{ productId: posterSmallId, quantity: 1 }, { productId: posterLargeId, quantity: 1 }]) });
        const page = await buyer.open(`${mainOrigin}/cart`);
        const { window } = page;
        await page.shown('[data-cart-checkout][href]');
        const answers: Array<() => void> = [];
        Object.assign(window, {
          fetch: async (path: string) => {
            const html = await (await app.request(`http://localhost${path}`, { headers: { host: hosts.main } })).text();
            await new Promise<void>((resolve) => { answers.push(resolve); });
            return { ok: true, redirected: false, text: async () => html };
          },
        });
        const answer = async (request: number) => {
          await vi.waitFor(() => expect(answers).toHaveLength(request), { timeout: 10_000 });
          answers[request - 1]?.();
          await new Promise((resolve) => { setTimeout(resolve); });
        };
        const field = (productId: string) => window.document.querySelector<HTMLInputElement>(`[data-cart-quantity="${productId}"]`);
        const type = (productId: string, quantity: string) => {
          const typed = field(productId);
          typed?.focus();
          if (typed) typed.value = quantity;
          typed?.dispatchEvent(new window.Event('input', { bubbles: true }));
        };
        const commit = (productId: string) => field(productId)?.dispatchEvent(new window.Event('change', { bubbles: true }));
        const shownState = () => ({
          quantities: [posterSmallId, posterLargeId].map((productId) => field(productId)?.value),
          stored: readStoredStorefrontCart(window.localStorage.getItem(STOREFRONT_CART_STORAGE_KEY)).map(({ quantity }) => quantity),
          checkout: window.document.querySelector('[data-cart-checkout][href]') !== null,
        });
        type(posterSmallId, '2');
        commit(posterSmallId);
        type(posterLargeId, '3');
        await answer(1);
        expect(shownState()).toEqual({ quantities: ['2', '3'], stored: [2, 1], checkout: false });
        expect(window.document.activeElement).toBe(field(posterLargeId));
        return { ...page, answer, field, type, commit, shownState };
      };

      it('stays in its field and is stored when the buyer confirms it', async () => {
        const { answer, commit, field, shownState, window } = await typingBuyer();
        field(posterLargeId)?.dispatchEvent(new window.Event('focusout', { bubbles: true }));
        commit(posterLargeId);
        await answer(2);

        expect(shownState()).toEqual({ quantities: ['2', '3'], stored: [2, 3], checkout: true });
        window.close();
      });

      it('gives way to the stored quantity when the shop refuses it', async () => {
        const { answer, commit, shownState, type, window } = await typingBuyer();
        type(posterLargeId, '6');
        commit(posterLargeId);
        await answer(2);

        expect(shownState()).toEqual({ quantities: ['2', '1'], stored: [2, 1], checkout: true });
        expect(window.document.querySelector('[data-cart-notice]:not([hidden])')?.textContent).toBe(storefrontCopyEn.cartLineMaximum.replace('{max}', '5'));
        window.close();
      });

      it('lets the page show the refreshed cart when the buyer types the old quantity back and leaves the field', async () => {
        const { answer, field, shownState, type, window } = await typingBuyer();
        type(posterLargeId, '1');
        field(posterLargeId)?.blur();
        await answer(2);

        expect(shownState()).toEqual({ quantities: ['2', '1'], stored: [2, 1], checkout: true });
        window.close();
      });
    });

    it('takes two openings of one checkout link for the same checkout and empties the cart at the first paid return', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
      const buyer = await buyerBrowser(app);
      await buyer.addPosters(mainOrigin, 2);
      const page = await buyer.open(`${mainOrigin}/cart`);
      const link = await page.shown('[data-cart-checkout][href]');
      const openInNewTab = () => {
        link.dispatchEvent(new page.window.MouseEvent('auxclick', { bubbles: true, button: 1 }));
        return page.window.localStorage.getItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY);
      };
      const returnAddress = new URL(link.getAttribute('href') ?? '').searchParams.get(CHECKOUT_RETURN_PARAM) ?? '';
      const renderedId = new URL(returnAddress).searchParams.get('handoff');

      expect([openInNewTab(), openInNewTab()]).toEqual([renderedId, renderedId]);
      page.leave();
      expect((await buyer.returnPaid(returnAddress)).message).toBe(storefrontCopyEn.cartPaid);
      expect(buyer.stored.get(mainOrigin)).toEqual({});

      await buyer.addPosters(mainOrigin, 1);
      expect((await buyer.returnPaid(returnAddress)).message).toBe(storefrontCopyEn.cartPaidWithoutHandoff);
      expect(buyer.pieces(mainOrigin)).toBe(1);
    });

    it('keeps the cart at the paid return of a checkout link when the link of a later page view was followed since', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
      const buyer = await buyerBrowser(app);
      await buyer.addPosters(mainOrigin, 2);
      const earlier = await buyer.openCheckout(mainOrigin);
      const later = await buyer.openCheckout(mainOrigin);

      expect(later).not.toBe(earlier);
      expect((await buyer.returnPaid(earlier)).message).toBe(storefrontCopyEn.cartPaidWithoutHandoff);
      expect(buyer.pieces(mainOrigin)).toBe(2);
    });

    it('keeps the unpaid cart of the main domain when the alias of the paid one stopped serving the shop during the checkout', async () => {
      const { checkoutSnapshots, readStatus } = paidCheckout();
      const shop = storefrontApp(storefrontModes[2][1], { ...withoutStorefrontAssignment(), checkoutSnapshots });
      const buyer = await buyerBrowser(shop.app);

      await buyer.addPosters(mainOrigin, 1);
      await buyer.openCheckout(mainOrigin);
      await buyer.addPosters(aliasOrigin, 2);
      const returnAddress = await buyer.openCheckout(aliasOrigin);
      await shop.assignSurface('storefront', 'd-main');
      const { returnUrl } = await readStatus(shop, returnAddress);
      expect(returnUrl).toBe(returnAddress);
      const answer = await buyer.returnPaid(returnUrl ?? '');

      expect({ unpaid: buyer.pieces(mainOrigin), outOfReach: buyer.pieces(aliasOrigin) }).toEqual({ unpaid: 1, outOfReach: 2 });
      expect(answer).toEqual({ address: `${mainOrigin}/cart`, message: storefrontCopyEn.cartPaidWithoutHandoff });
    });

    it('keeps the unpaid cart of an alias that became the Storefront when the paid cart returns to a main domain that is a listed return origin', async () => {
      const input = withoutStorefrontAssignment();
      const { checkoutSnapshots, readStatus } = paidCheckout();
      const shop = storefrontApp(storefrontModes[2][1], {
        ...input, checkoutSnapshots, settings: { ...input.settings, checkoutReturnOrigins: [mainOrigin] },
      });
      const buyer = await buyerBrowser(shop.app);

      await buyer.addPosters(aliasOrigin, 1);
      await buyer.openCheckout(aliasOrigin);
      await buyer.addPosters(mainOrigin, 2);
      const returnAddress = await buyer.openCheckout(mainOrigin);
      await shop.assignSurface('storefront', 'd-alias');
      const { returnUrl } = await readStatus(shop, returnAddress);
      expect(returnUrl).toBe(returnAddress);
      const answer = await buyer.returnPaid(returnUrl ?? '');

      expect({ unpaid: buyer.pieces(aliasOrigin), outOfReach: buyer.pieces(mainOrigin) }).toEqual({ unpaid: 1, outOfReach: 2 });
      expect(answer).toEqual({ address: `${aliasOrigin}/cart`, message: storefrontCopyEn.cartPaidWithoutHandoff });
    });

    it('empties the paid cart on the former main domain while that host still serves the shop and is a listed return origin', async () => {
      const input = withoutStorefrontAssignment();
      const { checkoutSnapshots, readStatus } = paidCheckout();
      const shop = storefrontApp(storefrontModes[2][1], {
        ...input, checkoutSnapshots, settings: { ...input.settings, checkoutReturnOrigins: [mainOrigin] },
      });
      const buyer = await buyerBrowser(shop.app);

      await buyer.addPosters(mainOrigin, 2);
      const returnAddress = await buyer.openCheckout(mainOrigin);
      await shop.assignSurface('main', 'd-alias');
      const { returnUrl } = await readStatus(shop, returnAddress);
      expect(returnUrl).toBe(returnAddress);
      expect((await get(shop.app, hosts.main, '/cart')).status).toBe(200);

      expect(await buyer.returnPaid(returnUrl ?? '')).toEqual({ address: `${mainOrigin}/cart`, message: storefrontCopyEn.cartPaid });
      expect(buyer.stored.get(mainOrigin)).toEqual({});
    });

    it('gives the paid buyer no return address when the Storefront left an origin that is not accepted otherwise', async () => {
      const { checkoutSnapshots, readStatus } = paidCheckout();
      const shop = storefrontApp(storefrontModes[2][1], { ...withoutStorefrontAssignment(), checkoutSnapshots });
      const buyer = await buyerBrowser(shop.app);
      await buyer.addPosters(mainOrigin, 2);
      const returnAddress = await buyer.openCheckout(mainOrigin);
      const beforeTheMove = await readStatus(shop, returnAddress);
      await shop.assignSurface('storefront', 'd-alias');
      const afterTheMove = await readStatus(shop, returnAddress);

      expect(beforeTheMove).toMatchObject({ status: 'paid', returnUrl: returnAddress, checkoutRef: 'ref-1' });
      expect(afterTheMove).toEqual({ status: 'paid' });
      expect((await get(shop.app, hosts.main, '/cart')).headers.get('location')).toBe(`${aliasOrigin}/cart`);
      expect(buyer.pieces(mainOrigin)).toBe(2);
    });

    describe('behind a proxy', () => {
      const publicOrigin = 'https://public.example.org';
      const platformOrigin = `http://${hosts.platform}`;
      const rewritingHost: Edge = (url) => ({ host: url.origin === publicOrigin ? hosts.platform : url.host });

      it('moves the buyer once, from a public address the workspace does not know to its platform address, and settles the cart there', async () => {
        const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
        const buyer = await buyerBrowser(app, rewritingHost);

        await buyer.addPosters(publicOrigin, 2);
        expect(buyer.moves).toEqual([`${platformOrigin}/p/poster#cart-origin`]);
        const returnAddress = await buyer.openCheckout(publicOrigin);
        expect(buyer.pieces(platformOrigin)).toBe(2);
        await buyer.returnPaid(returnAddress);

        expect(buyer.stored.get(publicOrigin)).toEqual({});
        expect(buyer.stored.get(platformOrigin)).toEqual({});
      });

      it.each(['/p/poster', '/cart?status=paid'])('moves the buyer once and offers no cart at %s when the proxy sends the stored address back', async (path) => {
        const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
        const buyer = await buyerBrowser(app, (url) => url.origin === platformOrigin
          ? { location: `${publicOrigin}${url.pathname}${url.search}` } : rewritingHost(url));
        const page = await buyer.open(`${publicOrigin}${path}`);

        expect(buyer.moves).toEqual([`${platformOrigin}${path}#cart-origin`]);
        expect(page.window.location.origin).toBe(publicOrigin);
        expect(page.window.document.querySelector('[data-cart-notice]:not([hidden])')?.textContent).toBe(storefrontCopyEn.cartOtherAddress);
        expect(page.window.document.documentElement.dataset.scripts).toBeUndefined();
        page.window.document.querySelector<HTMLElement>('[data-cart-add]')?.click();
        page.leave();
        expect(buyer.stored.get(publicOrigin)).toEqual({});
      });

      const sendingBack = (fragment: string): Edge => (url) => url.origin === platformOrigin
        ? { location: `${publicOrigin}${url.pathname}${url.search}${fragment}` } : rewritingHost(url);

      it.each(['/p/poster', '/cart?status=paid'])('moves a tab once from %s when the proxy sends it back with a fragment of its own', async (path) => {
        const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
        const buyer = await buyerBrowser(app, sendingBack('#shop'));
        const tab = new Map<string, Record<string, string>>();

        for (const visit of ['the first visit', 'a reload']) {
          const page = await buyer.open(`${publicOrigin}${path}`, tab);

          expect(page.window.location.origin, visit).toBe(publicOrigin);
          expect(page.window.document.querySelector('[data-cart-notice]:not([hidden])')?.textContent, visit).toBe(storefrontCopyEn.cartOtherAddress);
          page.leave();
        }
        expect(buyer.moves).toEqual([`${platformOrigin}${path}#cart-origin`]);
        expect(buyer.stored.get(publicOrigin)).toEqual({});
      });

      it('moves one tab from each page it opens at another address', async () => {
        const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
        const buyer = await buyerBrowser(app, rewritingHost);
        const tab = new Map<string, Record<string, string>>();

        for (const path of ['/p/poster', '/p/poster-large']) (await buyer.open(`${publicOrigin}${path}`, tab)).leave();

        expect(buyer.moves).toEqual([`${platformOrigin}/p/poster#cart-origin`, `${platformOrigin}/p/poster-large#cart-origin`]);
      });

      it('stays and offers no cart when the browser cannot note the move', async () => {
        const { app } = storefrontApp(storefrontModes[2][1], withoutStorefrontAssignment());
        const buyer = await buyerBrowser(app, rewritingHost, (window) => {
          Object.defineProperty(window, 'sessionStorage', { get: () => { throw new Error('Storage is blocked'); } });
        });
        const page = await buyer.open(`${publicOrigin}/p/poster`);

        expect(buyer.moves).toEqual([]);
        expect(page.window.document.querySelector('[data-cart-notice]:not([hidden])')?.textContent).toBe(storefrontCopyEn.cartOtherAddress);
        page.window.close();
      });

      it('keeps saying that the cart does not work at this address after the buyer chooses another variant', async () => {
        const input = { ...productInput(), assignments: withoutStorefrontAssignment().assignments };
        const stock = createStockRepositoryFake();
        stock.track(acme.id, posterSmallId, 3, 5);
        stock.track(acme.id, posterLargeId, 4, 5);
        const { app } = storefrontApp(storefrontModes[2][1], { ...input, stock: stock.repository });
        const buyer = await buyerBrowser(app, (url) => url.origin === platformOrigin
          ? { location: `${publicOrigin}${url.pathname}${url.search}` } : rewritingHost(url));
        const page = await buyer.open(`${publicOrigin}/p/poster`);
        const shownNotice = () => page.window.document.querySelector('[data-cart-notice]:not([hidden])')?.textContent;
        expect(shownNotice()).toBe(storefrontCopyEn.cartOtherAddress);

        for (const label of ['Large', 'Small']) {
          const variant = [...page.window.document.querySelectorAll<HTMLElement>('a[data-variant]')].find((link) => link.textContent?.includes(label));
          variant?.click();
          await vi.waitFor(() => expect(page.window.document.querySelector('a[data-variant][aria-current]')?.textContent).toContain(label));
          expect(shownNotice(), label).toBe(storefrontCopyEn.cartOtherAddress);
        }
        page.leave();
      });
    });

    it.each(['shop', 'alias', 'platform'] as const)('returns a buyer refused for lack of stock to the cart kept on the %s host and names the product', async (kind) => {
      const assignments = assigned.filter(({ role }) => kind === 'shop' || role !== 'storefront');
      const buyer = await buyerBrowser(storefrontApp(storefrontModes[2][1], { ...productInput(), assignments }).app);
      const workspaceOrigin = kind === 'shop' ? storefrontOrigin : memberOrigin;
      const cartOrigin = kind === 'platform' ? `http://${hosts.platform}` : `https://${hosts[kind]}`;
      const cart = storedStorefrontCart([{ productId: posterSmallId, quantity: 2 }]);
      buyer.stored.set(cartOrigin, { [STOREFRONT_CART_STORAGE_KEY]: cart });

      const cartPage = await buyer.open(`${cartOrigin}/cart`);
      const link = await cartPage.click('[data-cart-checkout][href]');
      const handoff = new URL(link.getAttribute('href') ?? '');
      await vi.waitFor(() => { expect(cartPage.window.localStorage.getItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY)).toBe(link.dataset.cartHandoff); }, { timeout: 10_000 });
      cartPage.leave();
      const returnUrl = resolveHostedCheckoutReturnUrl(handoff.searchParams.get(CHECKOUT_RETURN_PARAM), [workspaceOrigin]);
      const refusal = storefrontCartStockReturn({ returnUrl, storefrontOrigin: workspaceOrigin, productId: posterSmallId });
      const returned = await buyer.open(refusal ?? '');
      await vi.waitFor(() => {
        expect(returned.window.document.querySelector('[data-cart-notice]')?.textContent).toBe(storefrontCopyEn.cartStockRefusal.replace('{title}', 'Poster'));
      }, { timeout: 10_000 });

      expect(returned.window.location.href).toBe(`${cartOrigin}/cart`);
      returned.leave();
      expect(buyer.stored.get(cartOrigin)).toEqual({ [STOREFRONT_CART_STORAGE_KEY]: cart });
    });

    it('answers the cart without the built-in storefront or a known workspace as a deployment without it', async () => {
      const reference = guardedApp().app;
      const path = `/cart?lines=${posterSmallId}.1`;
      for (const [name, mode] of storefrontModes.slice(0, 2)) {
        const { app } = storefrontApp(mode, productInput());
        for (const kind of hostKinds) expect(await answerOf(await get(app, hosts[kind], path)), `${name} ${kind}`).toEqual(await answerOf(await get(reference, hosts[kind], path)));
      }
      const { app } = storefrontApp(storefrontModes[2][1], productInput());
      const unknown = await answerOf(await get(app, 'unknown.example.org', path));
      expect(unknown).toEqual(await answerOf(await get(reference, 'unknown.example.org', path)));
      expect(JSON.stringify(unknown)).not.toContain('storefront-');
    });

    it.each(['/p/unknown', '/p/draft', '/p/links-only', '/p/foreign', `/p/${posterSmallId}`, '/p/poster/extra', '/p/%E0%A4%A'])('answers %s with the not-found page', async (path) => {
      const response = await get(storefrontApp(storefrontModes[2][1], productInput()).app, hosts.shop, path);
      const html = await response.text();

      expect(response.status).toBe(404);
      expect(html).toContain(storefrontCopyEn.notFoundTitle);
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(htmlScripts(html)).toEqual([]);
      expect(htmlElements(html).filter(({ attributes }) => attributes['rel'] === 'canonical' || attributes['property'] === 'og:url')).toEqual([]);
    });

    it('serves product pages on a host that keeps the member area at /', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...productInput(), assignments: assigned.filter(({ role }) => role !== 'storefront') });
      const response = await get(app, hosts.main, '/p/poster');

      expect(response.status).toBe(200);
      expect(await response.text()).toContain(`<a href="/shop">${storefrontCopyEn.catalogueLink}</a>`);
    });

    it('answers a product address without the built-in storefront or a known workspace as a deployment without it', async () => {
      const reference = guardedApp().app;
      for (const path of ['/p/poster', '/p/poster?buy=1']) {
        for (const [name, mode] of storefrontModes.slice(0, 2)) {
          const { app } = storefrontApp(mode, productInput());
          for (const kind of hostKinds) expect(await answerOf(await get(app, hosts[kind], path)), `${name} ${kind}`).toEqual(await answerOf(await get(reference, hosts[kind], path)));
        }
        const { app } = storefrontApp(storefrontModes[2][1], productInput());
        const unknown = await answerOf(await get(app, 'unknown.example.org', path));
        expect(unknown).toEqual(await answerOf(await get(reference, 'unknown.example.org', path)));
        expect(JSON.stringify(unknown)).not.toContain('storefront-');
        expect((await get(app, hosts.pay, path)).headers.get('location')).toBe(`${storefrontOrigin}${path}`);
      }
    });

    it('answers no storefront document for a workspace named only by the tenant header', async () => {
      const visit = (app: Hono<AppVars>, host: string, path: string) =>
        app.request(`http://localhost${path}`, { headers: { host, [TENANT_HEADER]: acme.slug } });
      const reference = guardedApp({ assignments: [] }).app;
      const { app } = storefrontApp(storefrontModes[2][1], { ...productInput(), assignments: [] });
      for (const path of ['/shop', '/p/poster', '/p/poster?buy=1', '/p/unknown', '/cart', '/brand.css', '/shop/images/products/poster', '/offer/bundle', '/']) {
        const answer = await answerOf(await visit(app, 'unknown.example.org', path));

        expect(answer, path).toEqual(await answerOf(await visit(reference, 'unknown.example.org', path)));
        expect((await (await visit(app, 'unknown.example.org', path)).text()), path).not.toContain('storefront-');
      }
      for (const host of [hosts.platform, hosts.main]) expect((await visit(app, host, '/p/poster')).status, host).toBe(200);
    });

    it.each([
      ['/sitemap.xml', '/p/poster</loc>'],
      ['/robots.txt', null],
    ] as const)('answers %s of a workspace named only by the tenant header as a deployment without the storefront', async (path, storefrontMark) => {
      const input = { ...productInput(), assignments: [] };
      const { app } = storefrontApp(storefrontModes[2][1], input);
      const visit = async (target: Hono<AppVars>, headers: Record<string, string>) => {
        const response = await target.request(`http://localhost${path}`, { headers });
        return { status: response.status, body: await response.text() };
      };
      const byHeader = { host: 'unknown.example.org', [TENANT_HEADER]: acme.slug };
      const answer = await visit(app, byHeader);

      expect(answer.status).toBe(200);
      expect(answer).toEqual(await visit(guardedApp(input).app, byHeader));
      if (storefrontMark !== null) expect((await visit(app, { host: hosts.platform })).body).toContain(storefrontMark);
    });

    it.each([
      ['the product page', '/p/poster', 'data-storefront-product'],
      ['the sales-link page', '/offer/bundle', 'storefront-sales-link'],
      ['the cart', '/cart', 'data-storefront-cart'],
      ['the not-found page', '/cart/lines', 'storefront-not-found'],
      ['the brand stylesheet', '/brand.css', '--brand-accent'],
      ['a stored image', `/shop/images/products/${posterSmallId}`, 'PNG'],
    ])('answers %s to a workspace the host names and never to one only the tenant header names', async (_name, path, mark) => {
      const catalogue = productInput();
      const input = {
        ...catalogue, products: [...catalogue.products, ...salesLinkInput.products], prices: [...catalogue.prices, ...salesLinkInput.prices],
        salesLinks: salesLinkInput.salesLinks,
      };
      const visit = async (app: Hono<AppVars>, headers: Record<string, string>) => {
        const response = await app.request(`http://localhost${path}`, { headers });
        return { ...await answerOf(response), body: await response.text() };
      };
      const { app } = storefrontApp(storefrontModes[2][1], input);
      const byHeader = { host: 'unknown.example.org', [TENANT_HEADER]: acme.slug };
      const answer = await visit(app, byHeader);

      expect((await visit(app, { host: hosts.shop })).body).toContain(mark);
      expect(answer).toEqual(await visit(guardedApp(input).app, byHeader));
      expect(answer.body).not.toContain(mark);
    });

    it('answers the product page on a single-tenant address', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { ...productInput(), assignments: [], singleTenantMode: true });
      const response = await get(app, 'localhost:48730', '/p/poster');

      expect(response.status).toBe(200);
      expect(await response.text()).toContain('data-storefront-product');
    });

    it('answers the stored gallery images of an offered product only', async () => {
      const input = productInput();
      const { app } = storefrontApp(storefrontModes[2][1], input);
      const image = async (id: string, position: string) => {
        const response = await get(app, hosts.shop, `/shop/images/products/${id}/${position}`);
        return response.status === 200 ? new Uint8Array(await response.arrayBuffer()) : response.status;
      };

      expect(await image(posterSmallId, '0')).toEqual(imageBytes(1));
      expect(await image(posterSmallId, '1')).toEqual(imageBytes(7));
      input.files.calls.length = 0;
      for (const [id, position] of [[posterSmallId, '2'], [posterSmallId, '3'], [posterSmallId, '-1'], [posterSmallId, '01'], ['draft-id', '0'], ['links-only-id', '0'], ['foreign-id', '0'], ['unknown', '0']] as const) {
        expect(await image(id, position), `${id} ${position}`).toBe(404);
      }
      expect(input.files.calls).toEqual([]);
    });

    it('renders the shell in the workspace language', async () => {
      const { app } = storefrontApp(storefrontModes[2][1], { settings: { ...brandedSettings, defaultLanguage: 'pl' } });
      const html = await (await get(app, hosts.shop, '/p/one')).text();
      const catalogue = await (await get(app, hosts.shop, '/')).text();

      expect(html).toContain('<html lang="pl">');
      expect(html).toContain(storefrontCopyPl.notFoundTitle);
      expect(catalogue).toContain('<html lang="pl">');
      expect(catalogue).toContain(storefrontCopyPl.stockAvailable);
    });
  });

  const webRoutePaths = (): string[] => {
    const source = readWebRouteSource();
    const constants = new Map<string, string>([
      ['HOSTED_CART_PATH', HOSTED_CART_PATH],
      ['EMAIL_CHANGE_CONFIRM_PATH', EMAIL_CHANGE_CONFIRM_PATH],
      ...readWebAuthPathConstants(),
      ...Object.entries(MEMBER_ROUTE_PATHS).map(([key, value]): [string, string] => [`MEMBER_ROUTE_PATHS.${key}`, value]),
    ]);
    const routes = new Map<string, { parent: string; path: string }>();
    const declarations = [...source.matchAll(
      /const (\w+) = createRoute\(\{\s*getParentRoute: \(\) => (\w+),\s*(?:id: '[^']*',\s*)?(?:path: ('[^']*'|[\w.]+),)?/gu,
    )];
    const calls = source.split('createRoute(').slice(1).map((call) => call.slice(0, call.indexOf('});')));
    expect(declarations).toHaveLength(calls.length);
    expect(declarations.map(([, , , path]) => path !== undefined))
      .toEqual(calls.map((call) => /(?<![\w$.])path\s*:/u.test(call)));
    for (const [, name = '', parent = '', path] of declarations) {
      const literal = path === undefined ? '' : path.startsWith("'") ? path.slice(1, -1) : constants.get(path);
      if (literal === undefined) throw new Error(`Unknown path constant ${path ?? ''}`);
      routes.set(name, { parent, path: literal });
    }
    const fullPath = (name: string): string => {
      const route = routes.get(name);
      if (route === undefined) return '';
      const prefix = fullPath(route.parent);
      const segment = route.path.replaceAll(/^\/|\/$/gu, '');
      return segment === '' ? prefix : `${prefix}/${segment}`;
    };
    return [...new Set([...routes.keys()].map((name) => fullPath(name) || '/'))];
  };
  const serverRoutePaths = (): string[] => collectRuntimeRoutes()
    .filter((route) => route.method === 'GET' && !route.path.startsWith('/api/') && !route.path.includes('*'))
    .map((route) => route.path);
  const withSampleParameters = (path: string) => path.replaceAll(/[$:]\w+/gu, 'sample');
  const webDocumentPaths = (): string[] => webRoutePaths().map(withSampleParameters);
  const serverDocumentPaths = (): string[] => serverRoutePaths().map(withSampleParameters);
  const TABLE_PATHS_WITHOUT_ROUTE = ['/shop', '/p/one', '/cart', '/brand.css', '/shop/images/logo', '/assets/app.js', '/favicon.ico', '/color-scheme.js',
    '/link/guide', '/courses/javascript', '/unknown/page'];
  const WEB_ROUTES_WITHOUT_SURFACE_OWNER = ['/oauth/consent', '/oauth/error', '/platform/sign-in-clients'];
  const routePattern = (path: string) => new RegExp(`^${path.split('/')
    .map((segment) => /^[$:]/u.test(segment) ? '[^/]+' : segment.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('/')}$`, 'iu');

  it('gives every web and server document route a surface owner, apart from the listed web routes without one', () => {
    const paths = [...webDocumentPaths(), ...serverDocumentPaths()];

    expect(paths.filter((path) => surfacePathOwner(path) === 'unknown')).toEqual(WEB_ROUTES_WITHOUT_SURFACE_OWNER);
  });

  it('names in the path table only paths a router has, apart from the listed paths without a route', () => {
    const patterns = [...webRoutePaths(), ...serverRoutePaths()].map(routePattern);
    const tablePaths = [...new Set(pathTable.map(([path]) => new URL(path, 'http://localhost').pathname))];

    expect(tablePaths.filter((path) => !patterns.some((pattern) => pattern.test(path)))).toEqual(TABLE_PATHS_WITHOUT_ROUTE);
  });

  it.each([
    ['multi-workspace mode', false, Object.values(hosts)],
    ['single-workspace mode', true, ['localhost:48730', hosts.main, hosts.shop]],
  ])('answers every current document route of a workspace without assignments as before in %s', async (_mode, singleTenantMode, requestHosts) => {
    const guarded = guardedApp({ assignments: [], singleTenantMode }).app;
    const reference = guardedApp({ assignments: [], singleTenantMode }, buildUnguardedApp).app;
    const paths = [...webDocumentPaths(), ...serverDocumentPaths()];

    expect(paths).toEqual(expect.arrayContaining(['/', '/panel', '/panel/settings/redirects', '/my/courses/sample/lessons/sample',
      HOSTED_CART_PATH, '/checkout/sample', '/offer/sample', '/robots.txt', '/legal/sample']));
    for (const host of requestHosts) {
      for (const path of paths) {
        for (const query of ['', '?status=success', '?utm_source=mail']) {
          expect(await answerOf(await get(guarded, host, `${path}${query}`)), `${host} ${path}${query}`)
            .toEqual(await answerOf(await get(reference, host, `${path}${query}`)));
        }
      }
    }
  });

  it('marks the redirects and 404s of the surface rule as not storable', async () => {
    const { app } = guardedApp();
    const reference = guardedApp({}, buildUnguardedApp).app;
    const answers = [[hosts.main, '/panel', 302], [hosts.pay, '/my/products', 302], [hosts.shop, '/panel', 404], [hosts.main, '/shop', 404],
      [hosts.shop, '/panel/..%2Flegal', 404]] as const;
    for (const [host, path, status] of answers) {
      const response = await get(app, host, path);

      expect(response.status, `${host} ${path}`).toBe(status);
      expect(response.headers.get('cache-control'), `${host} ${path}`).toBe('no-store');
      expect(response.headers.get('vary'), `${host} ${path}`).toBeNull();
    }
    expect((await answerOf(await get(app, hosts.studio, '/panel')))).toEqual(await answerOf(await get(reference, hosts.studio, '/panel')));
  });

  it('answers 500 for the documents that reach the surface rule when reading the assignments fails, also without assignments', async () => {
    const failing = guardedApp({ assignments: [], failingAssignments: true }).app;
    const reference = guardedApp({ assignments: [] }, buildUnguardedApp).app;
    const failed: string[] = [];
    for (const [path] of pathTable) {
      const answer = await answerOf(await get(failing, hosts.main, path));
      if (answer.status === 500) failed.push(path);
      else expect(answer, path).toEqual(await answerOf(await get(reference, hosts.main, path)));
    }

    expect(pathTable.map(([path]) => path).filter((path) => !failed.includes(path))).toEqual(['/assets/app.js', '/favicon.ico',
      '/color-scheme.js', '/legal/terms', '/legal/terms/v/1', '/marketing/forms/newsletter', '/marketing/confirm/token', '/u/token',
      '/link/guide', '/manifest.webmanifest', '/.well-known/together-domain-check']);
  });

  it('derives the surfaces and redirect targets of a host from the workspace that owns it only', async () => {
    const otherDomains = [
      tenantDomainFixture({ id: 'd-other-main', tenantId: globex.id, domain: 'example.com', verified: true }),
      tenantDomainFixture({ id: 'd-other-pay', tenantId: globex.id, domain: 'pay.example.com', verified: true }),
    ];
    const domains = [...surfaceDomains, ...otherDomains];
    const paths = ['/', '/panel', '/my/products', '/login', '/checkout/product-1', '/offer/bundle?status=success'];
    const withoutOwnAssignments = guardedApp({ domains }).app;
    for (const host of ['example.com', 'pay.example.com']) {
      for (const path of paths) {
        const response = await get(withoutOwnAssignments, host, path);

        expect(response.status, `${host} ${path}`).toBe(200);
        expect(response.headers.get('location'), `${host} ${path}`).toBeNull();
      }
    }
    const withOwnAssignments = guardedApp({ domains, assignments: [...assigned,
      { tenantId: globex.id, role: 'main', domainId: 'd-other-main' }, { tenantId: globex.id, role: 'checkout', domainId: 'd-other-pay' }] }).app;
    const answers = await Promise.all([
      ['example.com', '/panel'], ['example.com', '/checkout/product-1'], ['pay.example.com', '/'], ['pay.example.com', '/panel'],
      ['pay.example.com', '/my/products'], [hosts.main, '/checkout/product-1'], [hosts.pay, '/my/products'],
    ].map(async ([host = '', path = '']) => {
      const response = await get(withOwnAssignments, host, path);
      return [host, path, response.status, response.headers.get('location')];
    }));

    expect(answers).toEqual([
      ['example.com', '/panel', 200, null],
      ['example.com', '/checkout/product-1', 302, 'https://pay.example.com/checkout/product-1'],
      ['pay.example.com', '/', 302, 'https://example.com/'],
      ['pay.example.com', '/panel', 404, null],
      ['pay.example.com', '/my/products', 302, 'https://example.com/my/products'],
      [hosts.main, '/checkout/product-1', 302, `${checkoutOrigin}/checkout/product-1`],
      [hosts.pay, '/my/products', 302, `${memberOrigin}/my/products`],
    ]);
  });

  it('reads the surface assignments once per workspace and resolves the workspace once per document request', async () => {
    const { app, base, surfaceReads } = guardedApp();
    const domainLookups = vi.spyOn(base.tenantDomains, 'findAnyByDomain');
    const slugLookups = vi.spyOn(base.tenants, 'findBySlug');
    const paths = ['/', '/panel', '/my/products', '/checkout/one', '/p/one', '/login', '/offer/bundle?status=success'];
    for (const kind of hostKinds) for (const path of paths) await get(app, hosts[kind], path);

    expect(surfaceReads).toEqual({ domains: 1, assignments: 1 });
    expect(domainLookups).toHaveBeenCalledTimes(paths.length * hostKinds.length);
    expect(slugLookups).toHaveBeenCalledTimes(paths.length);
  });
});
