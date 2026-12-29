import { furgonetkaCheckoutMapSchema } from '#core/domain/furgonetka.js';
import { parsedUrl } from '#core/domain/web-address.js';
import { publicSurfaceMapSchema } from '#core/domain/surface-domain.js';
import { tenantTeamMemberSchema, tenantTeamOrganizationSchema, addTenantAdminInputSchema, removeTenantAdminInputSchema } from '#core/domain/index.js';
import { createShopManagementKeyInputSchema, shopManagementKeyEventSchema, shopManagementKeyPublicSchema } from '#core/domain/index.js';
import { checkoutAnalyticsConfigSchema, checkoutPurchaseAnalyticsSchema, acceptedCheckoutReturnOriginsSchema } from '#core/domain/index.js';
import { emailChangeConfirmedSchema, emailChangeRequestedSchema, type emailChangeConfirmInputSchema, type emailChangeRequestInputSchema } from '#core/domain/index.js';
import { marketingUncertainGateSchema } from '#core/domain/index.js';
import { surfaceAssignmentClearInputSchema, surfaceAssignmentSetInputSchema, surfaceAssignmentsViewSchema } from '#core/domain/surface-domain.js';
import { ORDER_VERIFICATION_ROUTES } from './order-verification.js';
import { META_CAPI_ROUTES } from './meta-capi.js';
import { ORGANIZATION_ROUTES } from './organizations.js';
import { PLATFORM_SIGN_IN_CLIENT_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES, SIGN_IN_CLIENT_ROUTES } from './sign-in-clients.js';
import { metaCapiConfigSchema } from '#core/domain/meta-capi.js';
import { ORDER_FULFILMENT_ROUTES } from './order-fulfilment.js';
import { STAFF_REFUND_ROUTES } from './staff-refunds.js';
import { SUBSCRIPTION_CANCELLATION_ROUTES } from './subscription-cancellations.js';
import { BUYER_TIMELINE_ROUTES } from './buyer-timeline.js';
import { ORDER_CHANGE_ROUTES } from './order-changes.js';
import { CROSS_BORDER_VAT_ROUTES } from './cross-border-vat-routes.js';
import { FURGONETKA_ROUTES } from './furgonetka.js';

import { SHIPX_ROUTES } from './shipx.js';
import { COUPON_CODE_MAX_LENGTH, productStockSchema, productVatRateSchema, publicProductStockSchema, storableText, supportedCurrencySchema } from '#core/domain/index.js';
import { adjustStockInputSchema, enableStockTrackingInputSchema, stockThresholdInputSchema } from '#core/domain/index.js';
import { orderRefundJobViewSchema, orderRefundTotalsSchema, orderStaffRefundViewSchema } from '#core/domain/index.js';
import { SALES_LINK_ROUTES } from './sales-links.js';
import { SURVEY_ROUTES } from './surveys.js';
import { LIST_LAYOUT_ROUTES } from './list-layouts.js';
import { PUSH_DEVICE_ROUTES } from './push-devices.js';
import { campaignWithoutStatisticsSchema } from '#core/domain/telemetry-report.js';
import { telemetryConnectionSchema, telemetryStoreViewSchema } from '#core/domain/telemetry.js';
import { adoptStripeSubscriptionInputSchema, adoptStripeSubscriptionOutputSchema, listStripeSubscriptionsOutputSchema } from '#core/domain/index.js';

export { adoptStripeSubscriptionOutputSchema, listStripeSubscriptionsOutputSchema };
export const adoptStripeSubscriptionRequestSchema = adoptStripeSubscriptionInputSchema;

import { MARKETING_SIGNUP_ROUTES } from './marketing-signup-forms.js';
import { contactCampaignAudienceInputSchema, contactAudiencePreviewSchema } from '#core/domain/marketing-audience.js';
import { marketingSnsReceiptSchema } from '#core/domain/marketing-sns-inbox.js';
import { isValidSenderFromName, marketingBodyTextSchema, marketingReplyToSchema } from '#core/domain/index.js';
import { MARKETING_CONTACT_ROUTES } from './marketing-contacts.js';
import { z } from 'zod';
import { instanceDescriptionSchema } from '#core/domain/index.js';

import {
  signInNoticeSchema,
  accessItemSchema,
  attachModuleToCourseInputSchema,
  checkoutCartInputSchema,
  checkoutPersonalizationsSchema,
  checkoutSessionInputSchema,
  checkoutInlineRetireInputSchema,
  salesLinkVariantSelectionSchema,
  salesLinkPresentationFieldsSchema,
  checkoutSessionStatusInputSchema,
  couponCheckoutBreakdownSchema,
  couponRecurringDurationSchema,
  couponCreateInputSchema,
  couponOptionSchema,
  couponStatsItemSchema,
  courseLessonSchema,
  courseModuleSchema,
  courseSchema,
  courseStructureWithAccessSchema,
  createPostInputSchema,
  createSpaceInputSchema,
  deletePostInputSchema,
  deleteSpaceInputSchema,
  createEventInputSchema,
  deepHealthReportSchema,
  dmConversationRefSchema,
  eventIcsSchema,
  eventRefSchema,
  followSpaceInputSchema,
  listDmConversationsInputSchema,
  listDmMessagesInputSchema,
  listSpaceEventsInputSchema,
  listSpaceFeedInputSchema,
  markSpaceSeenInputSchema,
  memberHomeFeedInputSchema,
  memberHomeFeedSchema,
  memberSpaceSchema,
  publicDmConversationSchema,
  publicDmMessageSchema,
  publicSpaceEventSchema,
  reactToPostInputSchema,
  reactionSummarySchema,
  rsvpEventInputSchema,
  sendDmMessageInputSchema,
  signInMethodSchema,
  startDmConversationInputSchema,
  setSpaceArchivedInputSchema,
  spaceFeedSchema,
  updateEventInputSchema,
  upcomingEventsInputSchema,
  spaceSchema,
  staffSpaceSchema,
  updateSpaceInputSchema,
  updateProductInputSchema,
  detachModuleFromCourseInputSchema,
  discussionSchema,
  lessonReferencesSchema,
  lessonAttachmentMetadataSchema,
  lessonAttachmentUploadInputSchema,
  lessonAttachmentViewSchema,
  productDownloadAssetMetadataSchema,
  downloadCopySchema,
  productDownloadCompleteInputSchema,
  productDownloadAssetViewSchema,
  productDownloadUploadInputSchema,
  listDiscussionInputSchema,
  getThreadInputSchema,
  listReportsInputSchema,
  createApiKeyInputSchema,
  creatorOnboardingSchema,
  tenantSetupReadinessSchema,
  tenantRoutingSchema,
  tenantRedirectSchema,
  tenantRedirectCreateInputSchema,
  tenantRedirectDeleteInputSchema,
  tenantRedirectListQuerySchema,
  tenantRedirectUpdateInputSchema,
  contentVersionRestoreSchema,
  lessonEditionSchema,
  readerLessonEditionsSchema,
  markLessonEditionInputSchema,
  unmarkLessonEditionInputSchema,
  courseHistoryEntrySchema,
  entityVersionDetailSchema,
  restoreContentVersionInputSchema,
  versionPreviewFieldNameSchema,
  versionPreviewSchema,
  grantProductToMemberInputSchema,
  grantWindowStatusSchema,
  imageAssetUploadInputSchema,
  impersonationStartInputSchema,
  impersonationViewSchema,
  tenantAuditEventListQuerySchema,
  tenantAuditEventSchema,
  DEFAULT_LANGUAGE,
  languageSchema,
  type listOrdersQuerySchema,
  listStreamVideosInputSchema,
  m2mEnrollInputSchema,
  memberSubscriptionSchema,
  memberSubscriptionListItemSchema,
  memberSubscriptionSummarySchema,
  newProductPriceSchema,
  orderListItemSchema,
  orderReconciliationQuerySchema,
  paidWithoutGrantRowSchema,
  paymentEventRejectionListQuerySchema,
  paymentEventRejectionSchema,
  fa3InvoiceSummarySchema,
  invoiceSchema,
  importBatchResponseSchema,
  importAuditEventSchema,
  importValidationResponseSchema,
  importValidateRequestSchema,
  importWriteRequestSchema,
  priceIntervalSchema,
  priceKindSchema,
  productPriceSchema,
  orderExportFileSchema,
  playableCourseLessonSchema,
  exportOrdersQuerySchema,
  salesSummarySchema,
  memberExportFileSchema,
  memberGrantSchema,
  memberErasureRequestSchema,
  memberErasureRequestStatusSchema,
  memberErasureRequestWithMemberSchema,
  memberLearningSummarySchema,
  memberNavigationSchema,
  memberTimelineEventSchema,
  memberWithProductIdsSchema,
  memberSchema,
  setMemberBannedInputSchema,
  revokeGrantInputSchema,
  membershipSchema,
  newCourseLessonSchema,
  newCourseModuleSchema,
  newCourseSchema,
  notificationListInputSchema,
  notificationMarkReadInputSchema,
  notificationSchema,
  pinPostInputSchema,
  emailIntegrationTransportSchema,
  integrationProviderSchema,
  providerDiagnosticSchema,
  configureStripeInputSchema,
  stripeProbePermissionsInputSchema,
  stripeProbePermissionsOutputSchema,
  stripeModeSchema,
  postReportSchema,
  reportPostInputSchema,
  reportQueueSchema,
  resolveReportInputSchema,
  dmReportSchema,
  dmReportQueueSchema,
  dmReportReceiptSchema,
  listDmReportsInputSchema,
  reportDmConversationInputSchema,
  resolveDmReportInputSchema,
  newProductSchema,
  nextLessonSchema,
  publicNavigationSchema,
  publicPostSchema,
  postSearchHitSchema,
  productAccessIssuesSchema,
  productCoverUrlSchema,
  productImageSchema,
  productSlugSchema,
  productSchema,
  productTypeSchema,
  deliveryMethodSchema,
  memberFulfilmentSchema,
  publicProductComplianceSchema,
  publicProductPersonalizationSchema,
  publicProductVariantSchema,
  checkoutShippingInputSchema,
  publicShippingRateSchema,
  parcelLockerLookupSchema,
  progressViewSchema,
  searchPostsInputSchema,
  sendSupportMessageInputSchema,
  setTenantSecretInputSchema,
  staffRoleSchema,
  storageConfigurationSchema,
  streamVideoPageSchema,
  tenantApiKeyPublicSchema,
  tenantBrandingSchema,
  tenantSchema,
  tenantSecretKeySchema,
  tenantSecretMaskedSchema,
  tenantSettingsSchema,
  tenantSocialLinkSchema,
  tenantSupportPublicSchema,
  campaignSchema,
  campaignEngagementStatsSchema,
  campaignResultsSchema,
  consentDefinitionVersionSchema,
  consentDocumentRefSchema,
  consentDefinitionSchema,
  emailEventSchema,
  emailReputationSchema,
  emailLayoutSchema,
  emailSendExportFileSchema,
  emailSendExportQuerySchema,
  emailSendListQuerySchema,
  emailSendProjectionSchema,
  m2mTransactionalMessageInputSchema,
  schedulerRunListQuerySchema,
  schedulerRunSchema,
  schedulerRunTenantItemSchema,
  schedulerRunTenantSchema,
  schedulerRunTenantSummarySchema,
  snsWebhookDeliverySchema,
  suppressionSchema,
  tenantDocumentSchema,
  tenantDocumentVersionSchema,
  tenantSesSettingsSchema,
  updateTenantSettingsInputSchema,
  updateCourseInputSchema,
  updateCourseLessonInputSchema,
  updateCourseModuleInputSchema,
  updateLastViewedInputSchema,
  updatePostInputSchema,
  updateProductAccessItemsInputSchema,
  billingCorrectionSchema,
  lookupNipSchema,
  billingDataSchema,
  orderBillingDataSchema,
} from '#core/domain/index.js';
import type { PublicSpaceEventRef, PublicSpaceThreadInput } from '#core/domain/index.js';

/**
 * Single source of truth for the HTTP API shared by server and all clients.
 * Every route is described by its method, path and zod schemas; the server
 * implements them, `core/client` consumes them. Neither side hand-writes URLs
 * or response types anywhere else.
 */

const attestationSchema = z.object({
  version: z.string(),
  sha: z.string(),
});

export const healthLiveOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
});

export const healthReadyOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
  database: z.literal('up'),
});

export const healthOutputSchema = attestationSchema.extend({
  status: z.literal('ok'),
  database: z.enum(['up', 'down']),
  environment: z.string(),
  production: z.boolean(),
  commit: z.string().nullable(),
  databaseFingerprint: z.string().regex(/^[0-9a-f]{12}$/).nullable(),
  expectedMigrations: z.number().int().nonnegative(),
  appliedMigrations: z.number().int().nonnegative().nullable(),
  migrationJournal: z.enum(['missing', 'unreadable']).optional(),
  schemaCurrent: z.boolean(),
  schemaFingerprint: z.string().regex(/^[0-9a-f]{12}$/).nullable(),
  schemaFingerprintMatch: z.boolean().nullable(),
  ksefValidator: z.enum(['ok', 'unavailable']).optional(),
  instance: instanceDescriptionSchema.optional(),
});

export const deepHealthOutputSchema = deepHealthReportSchema;

export const emailDispatchOutputSchema = z.object({
  attemptsMade: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
});

export const EMAIL_DISPATCH_SECRET_HEADER = 'x-email-dispatch-secret';

export const authConfigOutputSchema = z.object({
  googleEnabled: z.boolean(),
  googleClientId: z.string().nullable().default(null),
  passkeysEnabled: z.boolean(),
  totpEnabled: z.boolean(),
  exposeMagicLinks: z.boolean(),
});

export const authResolveRequestSchema = z.object({
  email: z.string().email().max(254),
});

export type AuthResolveRequest = z.input<typeof authResolveRequestSchema>;

export const authResolveOutputSchema = z.object({
  methods: z.array(signInMethodSchema).min(1),
});

const meTenantSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  staffRole: staffRoleSchema.nullable(),
  memberId: z.string().nullable(),
  displayName: z.string().nullable().default(null),
  banned: z.boolean(),
  dmOptOut: z.boolean().default(false),
  language: languageSchema.nullable().default(null),
  videoAutoplay: z.boolean().nullable().default(null),
});

export const meOutputSchema = z.object({
  tenantAccess: z.enum(['none', 'member', 'staff']).default('none'),
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  emailVerified: z.boolean(),
  hasPassword: z.boolean().default(false),
  twoFactorEnabled: z.boolean().default(false),
  avatarUrl: z.string().nullable().default(null),
  tenant: meTenantSchema.nullable(),
  impersonation: impersonationViewSchema.nullable().default(null),
});

export const meProfileUpdateInputSchema = z.object({
  displayName: z.string().trim().min(1).max(200).nullable().optional(),
  dmOptOut: z.boolean().optional(),
  language: languageSchema.nullable().optional(),
  videoAutoplay: z.boolean().optional(),
});
export type MeProfileUpdateInput = z.infer<typeof meProfileUpdateInputSchema>;

export const meProfileUpdateOutputSchema = z.object({
  displayName: z.string().nullable(),
  dmOptOut: z.boolean().default(false),
  language: languageSchema.nullable().default(null),
  videoAutoplay: z.boolean().nullable().default(null),
});

export const avatarRemoveOutputSchema = z.object({ removed: z.literal(true) });

export const accountSessionsOutputSchema = z.object({
  sessions: z.array(z.object({
    id: z.string(),
    createdAt: z.string().datetime(),
    lastActiveAt: z.string().datetime(),
    userAgent: z.string().nullable(),
    current: z.boolean(),
  })),
});

export const accountSessionRevokeInputSchema = z.object({ sessionId: z.string().min(1) });
export type AccountSessionRevokeInput = z.infer<typeof accountSessionRevokeInputSchema>;

export const accountSessionRevokeOutputSchema = z.object({
  revoked: z.number().int().nonnegative(),
});

export type AccountEmailChangeRequestInput = z.input<typeof emailChangeRequestInputSchema>;
export const accountEmailChangeRequestOutputSchema = emailChangeRequestedSchema;

export type AccountEmailChangeConfirmInput = z.input<typeof emailChangeConfirmInputSchema>;
export const accountEmailChangeConfirmOutputSchema = emailChangeConfirmedSchema;

export const memberBillingOrdersQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(25),
});
export const memberBillingOrdersOutputSchema = z.object({
  orders: z.array(z.object({
    id: z.string(),
    createdAt: z.string().datetime(),
    billing: orderBillingDataSchema.nullable(),
    invoice: invoiceSchema.pick({ id: true, status: true, provider: true }).nullable().default(null),
  })),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export const tenantListOutputSchema = z.object({
  tenants: z.array(membershipSchema),
  memberTenants: z.array(meTenantSchema).default([]),
  canCreateTenant: z.boolean(),
  /** Non-null only for a platform owner on a disposable deployment. */
  dataResetEnvironment: z.string().min(1).nullable().default(null),
  oidcProviderEnabled: z.literal(true).optional(),
  oidcIssuerOrigin: z.string().url().regex(/^https?:\/\//u).refine((value) => parsedUrl(value)?.origin === value).optional(),
  canManageSignInClients: z.literal(true).optional(),
});

export const productsListOutputSchema = z.object({
  products: z.array(productSchema),
  stock: z.array(productStockSchema).default([]),
});

const publicOfferPriceSchema = z.object({
  id: z.string(),
  kind: priceKindSchema,
  interval: priceIntervalSchema.nullable(),
  amountCents: z.number().int().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

const publicLegalUrlsSchema = z.object({
  termsUrl: z.string().nullable().default(null),
  privacyUrl: z.string().nullable().default(null),
});

export const publicOfferQuerySchema = z.object({
  productRef: z.string().min(1).max(100).optional(),
});

export const publicOfferOutputSchema = z.object({
  salesLinks: z.array(z.object({ ...salesLinkPresentationFieldsSchema.shape, id: z.string(), slug: productSlugSchema, heading: z.string(), description: z.string(), totalCents: z.number().int().nonnegative(), currency: z.string(), soldOut: z.boolean().default(false), available: z.number().int().nonnegative().nullable().default(null) })).default([]),
  tenant: z.object({
    slug: z.string(),
    name: z.string(),
    signInNotice: signInNoticeSchema.default({ enabled: false, text: '' }),
    branding: tenantBrandingSchema.default({}),
    socialLinks: z.array(tenantSocialLinkSchema).default([]),
    legal: publicLegalUrlsSchema.default({}),
    support: tenantSupportPublicSchema.default({ url: null }),
    defaultLanguage: languageSchema.default(DEFAULT_LANGUAGE),
  }),
  contentVersion: z.number().int().positive(),
  previewLessons: z.array(z.object({
    id: z.string(),
    name: z.string(),
    courseId: z.string(),
  })).default([]),
  products: z.array(
    z.object({
      id: z.string(),
      type: productTypeSchema,
      deliveryMethod: deliveryMethodSchema.default('pickup'),
      compliance: publicProductComplianceSchema.nullable().default(null),
      personalization: publicProductPersonalizationSchema.nullable().default(null),
      variants: z.array(publicProductVariantSchema).default([]),
      slug: productSlugSchema,
      title: z.string(),
      description: z.string(),
      coverUrl: productCoverUrlSchema.nullable(),
      images: z.array(productImageSchema).default([]),
      vatRate: productVatRateSchema.nullable().optional(),
      vatExemptionBasis: z.string().nullable().optional(),
      priceCents: z.number().int().nonnegative(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      currencies: z.array(supportedCurrencySchema).default([]),
      prices: z.array(publicOfferPriceSchema),
      stock: publicProductStockSchema.default({ tracked: false, soldOut: false, low: false, available: null }),
      maxQuantity: z.number().int().min(0).default(1),
      marketingConsents: z.array(z.object({
        definitionId: z.string().min(1),
        label: z.string().min(1),
        doubleOptIn: z.boolean(),
        documentUrl: z.union([z.string().url(), z.string().regex(/^\/legal\/[^/]+\/v\/[1-9]\d*$/)]).nullable(),
      })).default([]),
    }),
  ),
  shippingRates: z.array(publicShippingRateSchema).default([]),
  inpostGeowidgetToken: z.string().nullable().default(null),
});

export type PublicOfferOutput = z.infer<typeof publicOfferOutputSchema>;

export const publicNavigationOutputSchema = z.object({
  navigation: publicNavigationSchema,
});

export const publicSurfacesOutputSchema = publicSurfaceMapSchema;

export const stripeTestRemoveOutputSchema = z.object({ removed: z.literal(true) });

export const stripeTestSessionInputSchema = z.object({ enabled: z.boolean() });
export const stripeTestSessionOutputSchema = z.object({ enabled: z.boolean() });
export const checkoutTestTokenMintInputSchema = z.object({ productId: z.string().min(1) }).strict();
export const checkoutTestTokenMintOutputSchema = z.object({ url: z.string().url(), expiresAt: z.string() });
export const checkoutTestTokenRedeemInputSchema = z.object({ token: z.string().max(256) }).strict();
export const checkoutTestTokenRedeemOutputSchema = z.object({ enabled: z.literal(true), expiresAt: z.string() });

export const publicCheckoutSessionStatusInputSchema = checkoutSessionStatusInputSchema.extend({
  statusVersion: z.string().regex(/^[1-9]\d{0,3}$/).refine((value) => Number(value) >= 2 && Number(value) <= 1000).optional(),
});

export const publicCheckoutSessionStatusOutputSchema = z.object({
  status: z.enum(['pending', 'paid', 'cancelled']),
  mode: z.enum(['live', 'test']).optional(),
  purchaseKind: z.enum(['one_time', 'subscription']).optional(),
  charged: z.boolean().optional(),
  clientReference: z.string().optional(),
  returnUrl: z.string().optional(),
  checkoutRef: z.string().optional(),
  analytics: checkoutPurchaseAnalyticsSchema.optional(),
  metaCapi: metaCapiConfigSchema.optional(),
}).strict();

export const publicParcelLockerOutputSchema = parcelLockerLookupSchema;

export const publicPaymentConfigOutputSchema = z.object({
  analytics: checkoutAnalyticsConfigSchema.nullable().optional(),
  canTest: z.boolean().default(false),
  testConfigured: z.boolean().default(false),
  testEnabled: z.boolean().default(false),
  testBuyerEmail: z.string().email().nullable().default(null),
  stripeConfigured: z.boolean(),
  stripePublishableKey: z.string().min(1).nullable().default(null),
  simulatedPaymentsEnabled: z.boolean(),
  checkoutReturnOrigins: acceptedCheckoutReturnOriginsSchema.default([]),
  shippingRates: z.array(publicShippingRateSchema).default([]),
  inpostGeowidgetToken: z.string().nullable().default(null),
  inpostGeowidgetWithheld: z.boolean().default(false),
  furgonetkaMap: furgonetkaCheckoutMapSchema.optional(),
});

export const checkoutSessionRequestSchema = checkoutSessionInputSchema;

export type CheckoutSessionRequest = z.input<typeof checkoutSessionRequestSchema>;

export const checkoutCartSessionRequestSchema = checkoutCartInputSchema;

export type CheckoutCartSessionRequest = z.input<typeof checkoutCartSessionRequestSchema>;

export const isCheckoutCartRequest = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && Object.hasOwn(body, 'lines');

export const checkoutSessionOutputSchema = z.object({
  url: z.string().url().optional(),
  clientSecret: z.string().min(1).optional(),
  inlineGeneration: z.number().int().positive().optional(),
  free: z.boolean().optional(),
  coupon: couponCheckoutBreakdownSchema.optional(),
}).refine(({ url, clientSecret, inlineGeneration, free }) => (url === undefined) !== (clientSecret === undefined) &&
  (inlineGeneration === undefined) === (clientSecret === undefined) && (!free || url !== undefined));

export const checkoutInlineRetireRequestSchema = checkoutInlineRetireInputSchema;

export type CheckoutInlineRetireRequest = z.input<typeof checkoutInlineRetireRequestSchema>;

export const checkoutInlineRetireOutputSchema = z.object({ retired: z.boolean() }).strict();

export const couponCheckoutValidationRequestSchema = checkoutSessionInputSchema.pick({
  salesLinkId: true,
  salesLinkSlug: true,
  variantSelections: true,
  productId: true,
  priceId: true,
  currency: true,
  email: true,
  couponCode: true,
}).required({ couponCode: true });

export type CouponCheckoutValidationRequest = z.input<
  typeof couponCheckoutValidationRequestSchema
>;

export const couponCartCheckoutValidationRequestSchema = checkoutCartInputSchema.pick({
  lines: true,
  currency: true,
  email: true,
  couponCode: true,
}).required({ couponCode: true });

export type CouponCartCheckoutValidationRequest = z.input<
  typeof couponCartCheckoutValidationRequestSchema
>;

export const couponCheckoutValidationOutputSchema = z.object({
  breakdown: couponCheckoutBreakdownSchema,
  recurringDuration: couponRecurringDurationSchema,
  unlockedShippingRates: z.array(publicShippingRateSchema).optional(),
});

export const termsConsentOutputSchema = z.object({
  recorded: z.boolean(),
});

export const termsConsentRequestSchema = z.object({
  accepted: z.boolean(),
});

export type TermsConsentRequest = z.input<typeof termsConsentRequestSchema>;

export const stripeWebhookOutputSchema = z.object({
  received: z.literal(true),
  processed: z.boolean(),
});

export const myProductsOutputSchema = z.object({
  products: z.array(
    z.object({
      id: z.string(),
      type: productTypeSchema,
      title: z.string(),
      description: z.string(),
      accessItems: z.array(accessItemSchema),
      priceCents: z.number().int().nonnegative(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      purchasable: z.boolean(),
      shippedTo: z.string().nullable().optional(),
      fulfilment: memberFulfilmentSchema.nullable().optional(),
      quantity: z.number().int().min(1).optional(),
      grantStatus: grantWindowStatusSchema,
      grantStartsAt: z.string().datetime(),
      grantExpiresAt: z.string().datetime().nullable(),
      subscription: memberSubscriptionSummarySchema.nullable(),
      downloads: z.array(productDownloadAssetViewSchema),
    }),
  ),
});

export { memberCreateInputSchema, type MemberCreateInput } from '#core/domain/member-creation.js';
export const memberCreateOutputSchema = z.object({ memberId: z.string().min(1) });

export const membersListOutputSchema = z.object({
  members: z.array(memberWithProductIdsSchema),
});

export const membersExportOutputSchema = memberExportFileSchema;
export const memberDataExportOutputSchema = memberExportFileSchema;

export const memberErasureRequestCreateInputSchema = z.object({
  confirmEmail: z.string().email(),
  reason: z.string().trim().max(2000).optional(),
});
export type MemberErasureRequestCreateInput = z.input<
  typeof memberErasureRequestCreateInputSchema
>;

export const memberErasureRequestOutputSchema = z.object({
  request: memberErasureRequestSchema.nullable(),
});
export const memberErasureRequestMutationOutputSchema = z.object({
  request: memberErasureRequestSchema,
});
export const memberErasureRequestsQuerySchema = z.object({
  status: memberErasureRequestStatusSchema.optional(),
});
export type MemberErasureRequestsQueryInput = z.input<
  typeof memberErasureRequestsQuerySchema
>;
export const memberErasureRequestsOutputSchema = z.object({
  requests: z.array(memberErasureRequestWithMemberSchema),
});
export const memberErasureRejectInputSchema = z.object({
  note: z.string().trim().min(1).max(2000),
});

export const memberRemoveInputSchema = z.object({
  memberId: z.string().min(1),
});

export type MemberRemoveInput = z.input<typeof memberRemoveInputSchema>;

const memberSubscriptionCancellationSchema = z.object({
  subscriptionId: z.string(),
  providerSubscriptionId: z.string().nullable(),
  outcome: z.enum(['canceled', 'already_canceled', 'skipped', 'failed']),
  message: z.string().nullable(),
});

export const memberRemoveOutputSchema = z.object({
  memberId: z.string(),
  subscriptionCancellations: z.array(memberSubscriptionCancellationSchema),
  deletedTeamInvitations: z.number().int().nonnegative(),
  erasureRequestId: z.string().nullable(),
});

export const impersonationStartRequestSchema = impersonationStartInputSchema;
export type ImpersonationStartRequest = z.input<typeof impersonationStartRequestSchema>;

export const impersonationStartOutputSchema = z.object({
  impersonation: impersonationViewSchema,
});

export const impersonationStopOutputSchema = z.object({ ended: z.boolean() });

export const tenantAuditEventsQuerySchema = tenantAuditEventListQuerySchema;
export type TenantAuditEventsQueryInput = z.input<typeof tenantAuditEventsQuerySchema>;

export const tenantAuditEventsOutputSchema = z.object({
  events: z.array(tenantAuditEventSchema),
  nextCursor: z.string().nullable(),
});

export const memberBanInputSchema = setMemberBannedInputSchema;
export type MemberBanInput = z.input<typeof memberBanInputSchema>;
export const memberBanOutputSchema = z.object({ member: memberSchema });

export {
  memberAccessTransferredSchema,
  memberEmailChangedSchema,
  type MemberEmailReassignmentInput,
} from '#core/domain/member-email-reassignment.js';

export const memberGrantsOutputSchema = z.object({
  grants: z.array(memberGrantSchema),
});

export const memberLearningSummaryOutputSchema = z.object({
  summary: memberLearningSummarySchema,
});

export const memberNavigationOutputSchema = z.object({
  navigation: memberNavigationSchema,
});

export const memberHomeFeedGetInputSchema = memberHomeFeedInputSchema;

export type MemberHomeFeedGetInput = z.input<typeof memberHomeFeedGetInputSchema>;

export const memberHomeFeedOutputSchema = z.object({
  feed: memberHomeFeedSchema,
});

export const memberTimelineOutputSchema = z.object({
  events: z.array(memberTimelineEventSchema),
});

export const memberCommerceOutputSchema = z.object({
  purchases: z.array(orderListItemSchema),
  activeSubscriptions: z.array(memberSubscriptionListItemSchema),
});

export const memberProgressResetInputSchema = z.object({
  memberId: z.string().min(1),
  courseId: z.string().min(1),
});

export type MemberProgressResetInput = z.input<typeof memberProgressResetInputSchema>;

export const memberProgressResetOutputSchema = z.object({
  reset: z.object({
    memberId: z.string(),
    courseId: z.string(),
    clearedLessonCount: z.number().int().nonnegative(),
  }),
});

export const grantCreateInputSchema = grantProductToMemberInputSchema;

export type GrantCreateInput = z.input<typeof grantCreateInputSchema>;

export const grantCreateOutputSchema = z.object({
  memberId: z.string(),
  grantId: z.string(),
  renewed: z.boolean(),
});

export const grantRevokeInputSchema = revokeGrantInputSchema;

export type GrantRevokeInput = z.input<typeof grantRevokeInputSchema>;

export const grantRevokeOutputSchema = z.object({
  grantId: z.string(),
  expiresAt: z.string().datetime(),
});

const magicLinkSchema = z.object({
  email: z.string(),
  url: z.string(),
  token: z.string(),
});

export const simulatePurchaseInputSchema = z.object({
  salesLinkId: z.string().min(1).optional(),
  salesLinkSlug: z.string().min(1).optional(),
  variantSelections: z.array(salesLinkVariantSelectionSchema).max(50).default([]),
  email: z.string().email(),
  productId: z.string().min(1),
  priceId: z.string().min(1).optional(),
  currency: supportedCurrencySchema.optional(),
  language: languageSchema.optional(),
  termsAccepted: z.boolean().optional(),
  marketingConsentDefinitionIds: z.array(z.string().min(1)).default([]),
  couponCode: z.string().trim().min(1).max(COUPON_CODE_MAX_LENGTH).refine(storableText).optional(),
  billing: billingDataSchema.optional(),
  invoiceRequested: z.boolean().optional(),
  shipping: checkoutShippingInputSchema.optional(),
  personalizations: checkoutPersonalizationsSchema.optional(),
});

export type SimulatePurchaseInput = z.input<typeof simulatePurchaseInputSchema>;

export const simulatePurchaseOutputSchema = z.object({
  memberId: z.string(),
  productId: z.string(),
  alreadyOwned: z.boolean(),
  subscriptionId: z.string().nullable(),
  orderId: z.string().nullable(),
  magicLink: magicLinkSchema.nullable(),
});

export const productPricesListOutputSchema = z.object({
  prices: z.array(productPriceSchema),
});

export const productPriceCreateInputSchema = newProductPriceSchema;

export type ProductPriceCreateInput = z.input<typeof productPriceCreateInputSchema>;

export const productPriceCreateOutputSchema = z.object({
  price: productPriceSchema,
});

export const productPriceDeactivateInputSchema = z.object({
  id: z.string().min(1),
});

export type ProductPriceDeactivateInput = z.input<typeof productPriceDeactivateInputSchema>;

export const productPriceDeactivateOutputSchema = z.object({
  price: productPriceSchema,
});

export const productStockOutputSchema = z.object({
  stock: productStockSchema.nullable(),
});

export const productStockEnableInputSchema = enableStockTrackingInputSchema;
export const productStockAdjustInputSchema = adjustStockInputSchema;
export const productStockThresholdInputSchema = stockThresholdInputSchema;

export type ProductStockEnableInput = z.input<typeof productStockEnableInputSchema>;
export type ProductStockAdjustInput = z.input<typeof productStockAdjustInputSchema>;
export type ProductStockThresholdInput = z.input<typeof productStockThresholdInputSchema>;

export const productStockWriteOutputSchema = z.object({
  stock: productStockSchema,
});

export type OrdersListQueryInput = z.input<typeof listOrdersQuerySchema>;

export const ordersListOutputSchema = z.object({
  sources: z.array(z.string()).default([]),
  orders: z.array(orderListItemSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export const orderDetailOutputSchema = z.object({
  order: orderListItemSchema,
  invoice: invoiceSchema.nullable().default(null),
  refundJob: orderRefundJobViewSchema.nullable().default(null),
  staffRefunds: z.array(orderStaffRefundViewSchema).default([]),
  refundTotals: orderRefundTotalsSchema.nullable().default(null),
});
export const invoicePreviewOutputSchema = z.object({
  summary: fa3InvoiceSummarySchema,
  xml: z.string(),
  structural: z.object({ ok: z.boolean(), errors: z.array(z.string()) }),
  xsdValid: z.boolean().nullable(),
  xsdErrors: z.array(z.string()),
});
export const invoicePreviewPdfOutputSchema = z.object({
  filename: z.string().regex(/^preview-[0-9]{4}-000000\.pdf$/u),
  contentType: z.literal('application/pdf'),
  bytes: z.instanceof(Uint8Array),
});
export const invoiceOutputSchema = z.object({ invoice: invoiceSchema });
export const orderBillingCorrectionInputSchema = billingCorrectionSchema;
export const orderBillingCorrectionOutputSchema = z.null();
export const checkoutBillingLookupInputSchema = z.object({ nip: lookupNipSchema }).strict();
export const billingLookupOutputSchema = z.object({
  companyName: z.string(),
  address: z.string(),
  postalCode: z.string(),
  city: z.string(),
  country: z.literal('PL'),
}).strict();
export type BillingLookupOutput = z.output<typeof billingLookupOutputSchema>;

export const ordersExportQuerySchema = exportOrdersQuerySchema;

export type OrdersExportQueryInput = z.input<typeof ordersExportQuerySchema>;

export const ordersExportOutputSchema = orderExportFileSchema;

export const ordersReconciliationQuerySchema = orderReconciliationQuerySchema;

export type OrdersReconciliationQueryInput = z.input<typeof ordersReconciliationQuerySchema>;

export const ordersReconciliationOutputSchema = z.object({
  rows: z.array(paidWithoutGrantRowSchema),
  checkedThrough: z.string().datetime(),
});

export const paymentEventRejectionsQuerySchema = paymentEventRejectionListQuerySchema;

export type PaymentEventRejectionsQueryInput = z.input<typeof paymentEventRejectionsQuerySchema>;

export const paymentEventRejectionsOutputSchema = z.object({
  rejections: z.array(paymentEventRejectionSchema),
});

export const salesSummaryOutputSchema = z.object({
  summary: salesSummarySchema,
});

export const couponStatsQuerySchema = z.object({
  partnerLabel: z.string().trim().min(1).max(200).optional(),
  cursorCreatedAt: z.string().datetime().optional(),
  cursorId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  since: z.string().datetime().optional(),
  through: z.string().datetime().optional(),
}).superRefine((value, ctx) => {
  if ((value.cursorCreatedAt === undefined) !== (value.cursorId === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Both cursor fields are required' });
  }
});
export type CouponStatsQueryInput = z.input<typeof couponStatsQuerySchema>;

export const couponStatsOutputSchema = z.object({
  items: z.array(couponStatsItemSchema),
  nextCursor: z.object({ createdAt: z.string().datetime(), id: z.string() }).nullable(),
});
export const couponOptionsOutputSchema = z.object({
  coupons: z.array(couponOptionSchema),
});
export const couponStatsDetailOutputSchema = z.object({ item: couponStatsItemSchema });
export const couponCreateRequestSchema = couponCreateInputSchema;
export type CouponCreateRequest = z.input<typeof couponCreateRequestSchema>;
export const couponOutputSchema = z.object({ coupon: couponStatsItemSchema.shape.coupon });
export const couponArchiveRequestSchema = z.object({ id: z.string().min(1) });
export type CouponArchiveRequest = z.input<typeof couponArchiveRequestSchema>;
export const couponStatsExportQuerySchema = z.object({
  format: z.enum(['csv', 'json']),
  partnerLabel: z.string().trim().min(1).max(200).optional(),
  since: z.string().datetime().optional(),
  through: z.string().datetime().optional(),
});
export type CouponStatsExportQueryInput = z.input<typeof couponStatsExportQuerySchema>;
export const couponStatsExportOutputSchema = z.object({
  filename: z.string(),
  mimeType: z.string(),
  content: z.string(),
});

export const subscriptionSimulateInputSchema = z.object({
  subscriptionId: z.string().min(1),
});

export type SubscriptionSimulateInput = z.input<typeof subscriptionSimulateInputSchema>;

export const subscriptionSimulateOutputSchema = z.object({
  subscription: memberSubscriptionSchema,
  processed: z.boolean(),
});

export const devMagicLinkOutputSchema = z.object({
  magicLink: magicLinkSchema.nullable(),
});

const devEmailSchema = z.object({
  to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  headers: z.record(z.string()),
  messageId: z.string().nullable(),
  createdAt: z.string(),
});

export const devEmailOutputSchema = z.object({
  email: devEmailSchema.nullable(),
});

export const tenantCreateInputSchema = z.object({
  slug: z.string(),
  name: tenantSchema.shape.name,
});

export type TenantCreateInput = z.input<typeof tenantCreateInputSchema>;

export const tenantCreateOutputSchema = z.object({
  tenant: tenantSchema,
});

export const productsCreateInputSchema = newProductSchema;

export const productsCreateOutputSchema = z.object({
  product: productSchema,
});

export const productsUpdateInputSchema = updateProductInputSchema;

export type ProductsUpdateInput = z.input<typeof productsUpdateInputSchema>;

export const productsUpdateOutputSchema = z.object({
  product: productSchema,
});

export const productsPublishInputSchema = z.object({
  id: z.string().min(1),
});

export type ProductsPublishInput = z.input<typeof productsPublishInputSchema>;

export const productsPublishOutputSchema = z.object({
  product: productSchema,
});

export const productsUnpublishInputSchema = z.object({
  id: z.string().min(1),
});

export type ProductsUnpublishInput = z.input<typeof productsUnpublishInputSchema>;

export const productsUnpublishOutputSchema = z.object({
  product: productSchema,
});

export const productsAccessItemsInputSchema = updateProductAccessItemsInputSchema;

export type ProductsAccessItemsInput = z.input<typeof productsAccessItemsInputSchema>;

export const productsAccessItemsOutputSchema = z.object({
  product: productSchema,
});

export const productsAccessIssuesOutputSchema = z.object({
  issues: z.array(productAccessIssuesSchema),
});

export const coursesListOutputSchema = z.object({
  courses: z.array(courseSchema),
});

export const modulesListOutputSchema = z.object({
  modules: z.array(courseModuleSchema),
});

export const lessonsListOutputSchema = z.object({
  lessons: z.array(courseLessonSchema),
});

export const courseCreateInputSchema = newCourseSchema;

export type CourseCreateInput = z.input<typeof courseCreateInputSchema>;

export const courseUpdateInputSchema = updateCourseInputSchema;

export type CourseUpdateInput = z.input<typeof courseUpdateInputSchema>;

export const courseOutputSchema = z.object({
  course: courseSchema,
});

export const moduleCreateInputSchema = newCourseModuleSchema;

export type ModuleCreateInput = z.input<typeof moduleCreateInputSchema>;

export const moduleUpdateInputSchema = updateCourseModuleInputSchema;

export type ModuleUpdateInput = z.input<typeof moduleUpdateInputSchema>;

export const moduleAttachInputSchema = attachModuleToCourseInputSchema;

export type ModuleAttachInput = z.input<typeof moduleAttachInputSchema>;

export const moduleDetachInputSchema = detachModuleFromCourseInputSchema;

export type ModuleDetachInput = z.input<typeof moduleDetachInputSchema>;

export const moduleOutputSchema = z.object({
  module: courseModuleSchema,
});

export const lessonCreateInputSchema = newCourseLessonSchema;

export type LessonCreateInput = z.input<typeof lessonCreateInputSchema>;

export const lessonUpdateInputSchema = updateCourseLessonInputSchema;

export type LessonUpdateInput = z.input<typeof lessonUpdateInputSchema>;

export const lessonOutputSchema = z.object({
  lesson: courseLessonSchema,
});

export const lessonReferencesOutputSchema = z.object({
  references: lessonReferencesSchema,
});

export const lessonDeleteOutputSchema = z.object({
  references: lessonReferencesSchema,
});

export const lessonAttachmentUploadRequestSchema = lessonAttachmentUploadInputSchema;

export type LessonAttachmentUploadRequest = z.input<typeof lessonAttachmentUploadRequestSchema>;

export const lessonAttachmentUploadOutputSchema = z.object({
  attachment: lessonAttachmentMetadataSchema,
  upload: z.object({
    url: z.string().url(),
    headers: z.record(z.string()),
    expiresAt: z.string().datetime(),
  }),
});

export const lessonAttachmentCompleteOutputSchema = z.object({
  attachment: lessonAttachmentViewSchema,
});

export const lessonAttachmentsOutputSchema = z.object({
  attachments: z.array(lessonAttachmentViewSchema),
});

export const lessonAttachmentDeleteOutputSchema = z.object({
  deleted: z.literal(true),
});

export const productDownloadUploadRequestSchema = productDownloadUploadInputSchema;

export type ProductDownloadUploadRequest = z.input<typeof productDownloadUploadRequestSchema>;

export const productDownloadUploadOutputSchema = z.object({
  asset: productDownloadAssetMetadataSchema,
  upload: z.object({
    url: z.string().url(),
    headers: z.record(z.string()),
    expiresAt: z.string().datetime(),
  }),
});

export const productDownloadCompleteRequestSchema = productDownloadCompleteInputSchema;

export const productDownloadCompleteOutputSchema = z.object({
  asset: productDownloadAssetMetadataSchema,
});

export const downloadCopiesOutputSchema = z.object({ copies: z.array(downloadCopySchema) });

export const productDownloadAssetsOutputSchema = z.object({
  assets: z.array(productDownloadAssetMetadataSchema),
  personalisationMaxBytes: z.number().int().positive().nullable().default(null),
});

export const productDownloadDeleteOutputSchema = z.object({
  deleted: z.literal(true),
});

export const imageAssetUploadRequestSchema = imageAssetUploadInputSchema;

export type ImageAssetUploadRequest = z.input<typeof imageAssetUploadRequestSchema>;

export const imageAssetUploadOutputSchema = z.object({
  key: z.string().min(1),
  servePath: z.string().startsWith('/'),
  upload: z.object({
    url: z.string().url(),
    headers: z.record(z.string()),
    expiresAt: z.string().datetime(),
  }),
});

export const imageAssetCompleteRequestSchema = z.object({
  key: z.string().min(1),
});

export const imageAssetCompleteOutputSchema = z.object({
  url: z.string().startsWith('/'),
});

export const shopImageAssetUploadOutputSchema = imageAssetUploadOutputSchema.extend({
  servePath: z.string().startsWith('/').nullable(),
  quarantined: z.literal(true).optional(),
});

export const shopImageAssetCompleteOutputSchema = imageAssetCompleteOutputSchema.extend({
  quarantined: z.literal(true).optional(),
});

export const lessonEditionsOutputSchema = readerLessonEditionsSchema;
export const lessonEditionOutputSchema = z.object({ edition: lessonEditionSchema });
export const lessonEditionUnmarkOutputSchema = z.object({ removed: z.literal(true) });
export { markLessonEditionInputSchema, unmarkLessonEditionInputSchema };
export type MarkLessonEditionInput = z.input<typeof markLessonEditionInputSchema>;
export type UnmarkLessonEditionInput = z.input<typeof unmarkLessonEditionInputSchema>;

export const contentHistoryOutputSchema = z.object({
  versions: z.array(courseHistoryEntrySchema),
});

export const contentVersionOutputSchema = z.object({
  version: entityVersionDetailSchema,
  preview: versionPreviewSchema,
  current: versionPreviewSchema.nullable(),
  changedFields: z.array(versionPreviewFieldNameSchema),
});

export const contentVersionRestoreInputSchema = restoreContentVersionInputSchema;

export type ContentVersionRestoreInput = z.input<typeof contentVersionRestoreInputSchema>;

export const contentVersionRestoreOutputSchema = z.object({
  restored: contentVersionRestoreSchema,
});

export const studentCoursesOutputSchema = z.object({
  courses: z.array(courseSchema),
});

export const courseStructureOutputSchema = z.object({
  structure: courseStructureWithAccessSchema,
});

export const studentLessonOutputSchema = z.object({
  lesson: playableCourseLessonSchema,
  authenticated: z.boolean(),
});

const bunnyPlaybackVideoSchema = z.object({
  kind: z.literal('bunny'),
  storageKey: z.string().min(1),
  videoId: z.string().min(1),
  libraryId: z.string().min(1),
  embedUrl: z.string().url(),
  hlsUrl: z.string().url().nullable(),
  signed: z.boolean(),
});

const externalPlaybackVideoSchema = z.object({
  kind: z.literal('external'),
  embedUrl: z.string().url(),
});

const unavailablePlaybackVideoSchema = z.object({
  kind: z.literal('unavailable'),
  storageKey: z.string().min(1),
  reason: z.enum(['missing_library_id', 'secret_invalid']),
});

export const lessonPlaybackVideoSchema = z.discriminatedUnion('kind', [
  bunnyPlaybackVideoSchema,
  externalPlaybackVideoSchema,
  unavailablePlaybackVideoSchema,
]);

export const studentLessonPlaybackOutputSchema = z.object({
  lessonId: z.string().min(1),
  expiresAt: z.string().datetime(),
  videos: z.array(lessonPlaybackVideoSchema),
});

export type LessonPlaybackVideo = z.infer<typeof lessonPlaybackVideoSchema>;
export type StudentLessonPlaybackOutput = z.infer<typeof studentLessonPlaybackOutputSchema>;

export const lessonCompleteInputSchema = z.object({
  lessonId: z.string().min(1),
  courseId: z.string().min(1).optional(),
});

export type LessonCompleteInput = z.input<typeof lessonCompleteInputSchema>;

export const lessonUncompleteInputSchema = z.object({
  lessonId: z.string().min(1),
  courseId: z.string().min(1).optional(),
});

export type LessonUncompleteInput = z.input<typeof lessonUncompleteInputSchema>;

export const lastViewedInputSchema = updateLastViewedInputSchema;

export type LastViewedInput = z.input<typeof lastViewedInputSchema>;

export const progressOutputSchema = z.object({
  progress: progressViewSchema,
});

export const nextLessonOutputSchema = z.object({
  next: nextLessonSchema,
});

export const postCreateInputSchema = createPostInputSchema;

export type PostCreateInput = z.input<typeof postCreateInputSchema>;

export const postUpdateInputSchema = updatePostInputSchema;

export type PostUpdateInput = z.input<typeof postUpdateInputSchema>;

export const postDeleteInputSchema = deletePostInputSchema;

export const postPurgeOutputSchema = z.object({ id: z.string().min(1) });
export type PostDeleteInput = z.input<typeof postDeleteInputSchema>;

export const postOutputSchema = z.object({
  post: publicPostSchema,
});

export const discussionGetInputSchema = listDiscussionInputSchema;

export type DiscussionGetInput = z.input<typeof discussionGetInputSchema>;

export const discussionThreadGetInputSchema = getThreadInputSchema;

export type DiscussionThreadGetInput = z.input<typeof discussionThreadGetInputSchema>;

export const discussionOutputSchema = z.object({
  discussion: discussionSchema,
});

export const threadSubscriptionOutputSchema = z.object({
  rootPostId: z.string(),
});

export const spacesListOutputSchema = z.object({
  spaces: z.array(memberSpaceSchema),
});

export const staffSpacesListOutputSchema = z.object({
  spaces: z.array(staffSpaceSchema),
});

export const spaceCreateInputSchema = createSpaceInputSchema;

export type SpaceCreateInput = z.input<typeof spaceCreateInputSchema>;

export const spaceUpdateInputSchema = updateSpaceInputSchema;

export type SpaceUpdateInput = z.input<typeof spaceUpdateInputSchema>;

export const spaceDeleteInputSchema = deleteSpaceInputSchema;

export type SpaceDeleteInput = z.input<typeof spaceDeleteInputSchema>;

export const spaceArchiveInputSchema = setSpaceArchivedInputSchema;

export type SpaceArchiveInput = z.input<typeof spaceArchiveInputSchema>;

export const spaceOutputSchema = z.object({
  space: spaceSchema,
});

export const spaceDeleteOutputSchema = z.object({
  spaceId: z.string(),
});

export const spaceFeedGetInputSchema = listSpaceFeedInputSchema;

export type SpaceFeedGetInput = z.input<typeof spaceFeedGetInputSchema>;

export const spaceFeedOutputSchema = z.object({
  feed: spaceFeedSchema,
});

export type PublicSpaceThreadGetInput = PublicSpaceThreadInput;

export const spaceFollowInputSchema = followSpaceInputSchema;

export type SpaceFollowInput = z.input<typeof spaceFollowInputSchema>;

export const spaceFollowOutputSchema = z.object({
  spaceId: z.string(),
  isFollowing: z.boolean(),
});

export const spaceSeenInputSchema = markSpaceSeenInputSchema;

export type SpaceSeenInput = z.input<typeof spaceSeenInputSchema>;

export const spaceSeenOutputSchema = z.object({
  spaceId: z.string(),
  seenAt: z.string().datetime(),
});

export const postReactInputSchema = reactToPostInputSchema;

export type PostReactInput = z.input<typeof postReactInputSchema>;

export const postReactOutputSchema = z.object({
  postId: z.string(),
  reactions: z.array(reactionSummarySchema),
});

export const postPinInputSchema = pinPostInputSchema;

export type PostPinInput = z.input<typeof postPinInputSchema>;

export const postPinOutputSchema = z.object({
  post: publicPostSchema,
});

export const postReportInputSchema = reportPostInputSchema;
export type PostReportInput = z.input<typeof postReportInputSchema>;
export const postReportOutputSchema = z.object({ report: postReportSchema });

export const reportsListInputSchema = listReportsInputSchema;
export type ReportsListInput = z.input<typeof reportsListInputSchema>;
export const reportsListOutputSchema = reportQueueSchema;

export const reportResolveInputSchema = resolveReportInputSchema;
export type ReportResolveInput = z.input<typeof reportResolveInputSchema>;
export const reportResolveOutputSchema = z.object({ report: postReportSchema });

export const dmReportInputSchema = reportDmConversationInputSchema;
export type DmReportInput = z.input<typeof dmReportInputSchema>;
export const dmReportOutputSchema = z.object({ report: dmReportReceiptSchema });

export const dmReportsListInputSchema = listDmReportsInputSchema;
export type DmReportsListInput = z.input<typeof dmReportsListInputSchema>;
export const dmReportsListOutputSchema = dmReportQueueSchema;

export const dmReportResolveInputSchema = resolveDmReportInputSchema;
export type DmReportResolveInput = z.input<typeof dmReportResolveInputSchema>;
export const dmReportResolveOutputSchema = z.object({ report: dmReportSchema });

export const postsSearchInputSchema = searchPostsInputSchema;

export type PostsSearchInput = z.input<typeof postsSearchInputSchema>;

export const postsSearchOutputSchema = z.object({
  hits: z.array(postSearchHitSchema),
});

export const notificationsListInputSchema = notificationListInputSchema;

export type NotificationsListInput = z.input<typeof notificationsListInputSchema>;

export const notificationsListOutputSchema = z.object({
  notifications: z.array(notificationSchema),
  nextCursor: z.string().nullable(),
});

export const notificationStreamFrameSchema = z.object({
  id: z.string(),
  kind: z.string().min(1).optional(),
});

export const notificationReadInputSchema = notificationMarkReadInputSchema;

export type NotificationReadInput = z.input<typeof notificationReadInputSchema>;

export const notificationReadOutputSchema = z.object({
  notification: notificationSchema,
});

export const notificationsReadAllOutputSchema = z.object({
  read: z.number().int().nonnegative(),
});

export const notificationsUnreadOutputSchema = z.object({
  unread: z.number().int().nonnegative(),
});

export const messagesListInputSchema = listDmConversationsInputSchema;

export type MessagesListInput = z.input<typeof messagesListInputSchema>;

export const messagesListOutputSchema = z.object({
  conversations: z.array(publicDmConversationSchema),
  nextCursor: z.string().nullable(),
});

export const messagesThreadInputSchema = listDmMessagesInputSchema;

export type MessagesThreadInput = z.input<typeof messagesThreadInputSchema>;

export const messagesThreadOutputSchema = z.object({
  conversation: publicDmConversationSchema,
  messages: z.array(publicDmMessageSchema),
  nextCursor: z.string().nullable(),
});

export const messagesStartInputSchema = startDmConversationInputSchema;

export type MessagesStartInput = z.input<typeof messagesStartInputSchema>;

export const messagesStartOutputSchema = z.object({
  conversation: publicDmConversationSchema,
});

export const messagesSendInputSchema = sendDmMessageInputSchema;

export type MessagesSendInput = z.input<typeof messagesSendInputSchema>;

export const messagesSendOutputSchema = z.object({
  message: publicDmMessageSchema,
});

export const messagesReadInputSchema = dmConversationRefSchema;

export type MessagesReadInput = z.input<typeof messagesReadInputSchema>;

export const messagesReadOutputSchema = z.object({
  conversationId: z.string(),
  lastReadAt: z.string().datetime(),
});

export const messagesUnreadOutputSchema = z.object({
  unread: z.number().int().nonnegative(),
});

export const messagesBlockInputSchema = dmConversationRefSchema;

export type MessagesBlockInput = z.input<typeof messagesBlockInputSchema>;

export const messagesBlockOutputSchema = z.object({
  conversation: publicDmConversationSchema,
});

export const eventsBySpaceInputSchema = listSpaceEventsInputSchema;

export type EventsBySpaceInput = z.input<typeof eventsBySpaceInputSchema>;

export const eventsListOutputSchema = z.object({
  events: z.array(publicSpaceEventSchema),
  nextCursor: z.string().nullable(),
});

export const eventCreateInputSchema = createEventInputSchema;

export type EventCreateInput = z.input<typeof eventCreateInputSchema>;

export const eventUpdateInputSchema = updateEventInputSchema;

export type EventUpdateInput = z.input<typeof eventUpdateInputSchema>;

export const eventRefInputSchema = eventRefSchema;

export type EventRefInput = z.input<typeof eventRefInputSchema>;

export const eventOutputSchema = z.object({
  event: publicSpaceEventSchema,
});

export const eventDeleteOutputSchema = z.object({
  eventId: z.string(),
});

export const eventRsvpInputSchema = rsvpEventInputSchema;

export type EventRsvpInput = z.input<typeof eventRsvpInputSchema>;

export const eventIcsOutputSchema = eventIcsSchema;

export const memberUpcomingEventsInputSchema = upcomingEventsInputSchema;

export type MemberUpcomingEventsInput = z.input<typeof memberUpcomingEventsInputSchema>;

export const memberUpcomingEventsOutputSchema = z.object({
  events: z.array(publicSpaceEventSchema),
});

export type PublicSpaceEventInput = PublicSpaceEventRef;

export const devGrantOutputSchema = z.object({
  memberId: z.string(),
  productId: z.string(),
  granted: z.boolean(),
  expiresAt: z.string().datetime().nullable(),
});

export const apiKeysListOutputSchema = z.object({
  apiKeys: z.array(tenantApiKeyPublicSchema),
});

export const apiKeyCreateInputSchema = createApiKeyInputSchema;

export type ApiKeyCreateInput = z.input<typeof apiKeyCreateInputSchema>;

export const apiKeyCreateOutputSchema = z.object({
  apiKey: tenantApiKeyPublicSchema,
  secret: z.string(),
});

export const apiKeyRevokeInputSchema = z.object({
  id: z.string().min(1),
});

export type ApiKeyRevokeInput = z.input<typeof apiKeyRevokeInputSchema>;

export const apiKeyRevokeOutputSchema = z.object({
  apiKey: tenantApiKeyPublicSchema,
});

export const apiKeysShopManagementListOutputSchema = z.object({
  apiKeys: z.array(shopManagementKeyPublicSchema),
});

export const apiKeysShopManagementCreateInputSchema = createShopManagementKeyInputSchema;

export type ApiKeysShopManagementCreateInput = z.input<typeof apiKeysShopManagementCreateInputSchema>;

export const apiKeysShopManagementCreateOutputSchema = z.object({
  apiKey: shopManagementKeyPublicSchema,
  secret: z.string(),
});

export const apiKeysShopManagementRevokeInputSchema = z.object({
  id: z.string().min(1),
});

export const apiKeysShopManagementRevokeOutputSchema = z.object({
  apiKey: shopManagementKeyPublicSchema,
});

export const apiKeysShopManagementPurgeOutputSchema = z.object({
  purged: z.number().int().min(0),
});

export const apiKeysShopManagementEventsQuerySchema = z.object({
  keyId: z.string().min(1).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ApiKeysShopManagementEventsQuery = z.input<typeof apiKeysShopManagementEventsQuerySchema>;

export const apiKeysShopManagementEventsOutputSchema = z.object({
  events: z.array(shopManagementKeyEventSchema),
  nextCursor: z.string().nullable(),
});

export const apiKeyImportAuditQuerySchema = z.object({
  id: z.string().min(1),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ApiKeyImportAuditQuery = z.input<typeof apiKeyImportAuditQuerySchema>;

export const apiKeyImportAuditOutputSchema = z.object({
  events: z.array(importAuditEventSchema),
  nextCursor: z.string().nullable(),
});

export const tenantSecretsListOutputSchema = z.object({
  secrets: z.array(tenantSecretMaskedSchema),
  stripeMode: stripeModeSchema.nullable(),
  stripeWebhookUrl: z.string().url(),
  stripeElementsEnabled: z.boolean().optional(),
  stripeTestLastEventAt: z.string().datetime().nullable().default(null),
});

export const tenantSecretSetInputSchema = setTenantSecretInputSchema;

export type TenantSecretSetInput = z.input<typeof tenantSecretSetInputSchema>;

export const tenantSecretSetOutputSchema = z.object({
  secret: tenantSecretMaskedSchema,
});

export const tenantSecretDeleteInputSchema = z.object({
  key: tenantSecretKeySchema,
});

export type TenantSecretDeleteInput = z.input<typeof tenantSecretDeleteInputSchema>;

export const tenantSecretDeleteOutputSchema = z.object({
  key: tenantSecretKeySchema,
});

const memberSettingsSchema = z.object({
  billingPortalUrl: tenantSettingsSchema.shape.billingPortalUrl,
  supportConfigured: z.boolean(),
  supportUrl: tenantSettingsSchema.shape.supportUrl,
  videoAutoplayDefault: z.boolean(),
  memberVideoAutoplayOverride: z.boolean(),
});

export const memberSettingsOutputSchema = z.object({
  settings: memberSettingsSchema,
});

export const tenantSettingsOutputSchema = z.object({
  settings: tenantSettingsSchema,
  personalisationMaxBytes: z.number().int().positive().nullable().default(null),
});

export const onboardingOutputSchema = z.object({
  onboarding: creatorOnboardingSchema,
});

export const tenantSetupReadinessOutputSchema = z.object({
  setup: tenantSetupReadinessSchema,
});

export const tenantRoutingOutputSchema = z.object({
  routing: tenantRoutingSchema,
});

export const tenantTeamOutputSchema = z.object({
  members: z.array(tenantTeamMemberSchema),
  organization: tenantTeamOrganizationSchema.nullable().default(null),
});
export const tenantTeamAddSchema = addTenantAdminInputSchema;
export const tenantTeamRemoveSchema = removeTenantAdminInputSchema;
export const tenantTeamInvitationOutputSchema = z.object({ status: z.literal('invitation_sent') });
export const tenantTeamMutationOutputSchema = z.object({ userId: z.string().min(1) });

export const tenantRedirectsOutputSchema = z.object({
  redirects: z.array(tenantRedirectSchema),
  total: z.number().int().nonnegative(),
});

export const tenantRedirectsQuerySchema = tenantRedirectListQuerySchema;

export type TenantRedirectsQueryInput = z.input<typeof tenantRedirectsQuerySchema>;

export const tenantRedirectCreateSchema = tenantRedirectCreateInputSchema;

export type TenantRedirectCreateBody = z.input<typeof tenantRedirectCreateSchema>;

export const tenantRedirectUpdateSchema = tenantRedirectUpdateInputSchema;

export type TenantRedirectUpdateBody = z.input<typeof tenantRedirectUpdateSchema>;

export const tenantRedirectDeleteSchema = tenantRedirectDeleteInputSchema;

export type TenantRedirectDeleteBody = z.input<typeof tenantRedirectDeleteSchema>;

export const tenantRedirectOutputSchema = z.object({
  redirect: tenantRedirectSchema,
});

export const tenantRedirectDeleteOutputSchema = z.object({
  id: z.string().min(1),
});

export const tenantDomainInputSchema = z.object({
  domain: z.string().trim().min(1).max(253),
});

export type TenantDomainInput = z.infer<typeof tenantDomainInputSchema>;

export const tenantDomainRemovalOutputSchema = z.object({
  routing: tenantRoutingSchema,
  redirectTo: z.string().url().nullable(),
});

export const surfaceAssignmentsOutputSchema = z.object({ surfaces: surfaceAssignmentsViewSchema });
export const surfaceAssignmentSetSchema = surfaceAssignmentSetInputSchema;
export const surfaceAssignmentClearSchema = surfaceAssignmentClearInputSchema;

export const tenantSettingsUpdateInputSchema = updateTenantSettingsInputSchema;

export type TenantSettingsUpdateInput = z.input<typeof tenantSettingsUpdateInputSchema>;

export const supportMessageInputSchema = sendSupportMessageInputSchema;

export type SupportMessageInput = z.input<typeof supportMessageInputSchema>;

export const supportMessageOutputSchema = z.object({ queued: z.literal(true) });

export const platformDataResetInputSchema = z.object({
  confirmation: z.string().min(1).max(100),
});

export type PlatformDataResetInput = z.input<typeof platformDataResetInputSchema>;

export const platformDataResetOutputSchema = z.object({
  environment: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  wiped: z.array(z.object({
    table: z.string().min(1),
    rows: z.number().int().nonnegative(),
  })),
});

export const integrationTestInputSchema = z.object({
  provider: integrationProviderSchema,
  emailTransport: emailIntegrationTransportSchema.optional(),
  language: languageSchema.optional(),
}).superRefine((input, ctx) => {
  if (input.emailTransport !== undefined && input.provider !== 'email') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'An email transport can only be selected for the email provider',
      path: ['emailTransport'],
    });
  }
});

export type IntegrationTestInput = z.input<typeof integrationTestInputSchema>;

export const integrationTestOutputSchema = z.object({
  diagnostic: providerDiagnosticSchema,
});

export const telemetryStoreInputSchema = telemetryConnectionSchema;
export const telemetryStoreOutputSchema = telemetryStoreViewSchema;

export const storageProbeInputSchema = storageConfigurationSchema;

export type StorageProbeInput = z.input<typeof storageProbeInputSchema>;

export const storageProbeOutputSchema = z.object({
  diagnostic: providerDiagnosticSchema,
});

export const storageConfigureInputSchema = storageConfigurationSchema;

export type StorageConfigureInput = z.input<typeof storageConfigureInputSchema>;

export const storageConfigureOutputSchema = z.object({
  diagnostic: providerDiagnosticSchema,
  secret: tenantSecretMaskedSchema,
});

export { stripeProbePermissionsInputSchema, stripeProbePermissionsOutputSchema };

export const stripeConfigureInputSchema = configureStripeInputSchema;

export type StripeConfigureInput = z.input<typeof stripeConfigureInputSchema>;

export const stripeConfigureOutputSchema = z.object({
  mode: stripeModeSchema,
  webhookUrl: z.string().url(),
});

export const ifirmaTestConnectionOutputSchema = z.object({
  ok: z.literal(true),
  diagnostic: z.string(),
});

export const ksefTestConnectionInputSchema = z.object({
  mode: z.enum(['live', 'test']).default('live'),
});

export const ksefTestConnectionOutputSchema = z.object({
  ok: z.literal(true),
  diagnostic: z.string(),
});

export const bunnyVideosInputSchema = listStreamVideosInputSchema;

export const bunnyVideosOutputSchema = z.object({
  page: streamVideoPageSchema,
});

export const bunnyTestConnectionOutputSchema = z.object({
  ok: z.literal(true),
  diagnostic: z.string(),
});

export const m2mEnrollRequestSchema = m2mEnrollInputSchema;

export type M2mEnrollRequest = z.input<typeof m2mEnrollRequestSchema>;

export const m2mEnrollOutputSchema = z.object({
  memberId: z.string(),
  grantId: z.string(),
  renewed: z.boolean(),
  magicLink: magicLinkSchema.nullable(),
});

export const m2mTransactionalMessageRequestSchema = m2mTransactionalMessageInputSchema;

export type M2mTransactionalMessageRequest = z.input<typeof m2mTransactionalMessageRequestSchema>;

export const m2mTransactionalMessageOutputSchema = z.object({
  messageId: z.string().min(1),
  statusUrl: z.string().min(1),
});

export const m2mTransactionalMessageStatusOutputSchema = z.object({
  send: emailSendProjectionSchema,
  events: z.array(emailEventSchema),
});

export const m2mImportWriteRequestSchema = importWriteRequestSchema;

export const m2mImportValidateRequestSchema = importValidateRequestSchema;

export const m2mImportBatchOutputSchema = importBatchResponseSchema;

export const m2mImportValidationOutputSchema = importValidationResponseSchema;

export const marketingConsentDefinitionCreateInputSchema = z.object({
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  label: z.string().trim().min(1),
  doubleOptIn: z.boolean().default(true),
  footerLabel: z.string().trim().max(200).nullable().default(null),
  documentRef: consentDocumentRefSchema,
});

export const marketingConsentDefinitionsOutputSchema = z.object({ definitions: z.array(consentDefinitionSchema) });
export const marketingConsentDefinitionOutputSchema = z.object({ definition: consentDefinitionSchema.nullable() });
export const marketingConsentDefinitionDetailOutputSchema = z.object({
  definition: consentDefinitionSchema,
  versions: z.array(consentDefinitionVersionSchema),
});
export const marketingConsentDefinitionUpdateInputSchema = z.object({
  definitionId: z.string().min(1),
  label: z.string().trim().min(1),
  doubleOptIn: z.boolean(),
  footerLabel: z.string().trim().max(200).nullable().default(null),
  documentRef: consentDocumentRefSchema,
  status: z.enum(['active', 'archived']),
});
export const marketingCampaignCreateInputSchema = z.object({
  audience: contactCampaignAudienceInputSchema.optional(),
  name: z.string().trim().min(1), subject: z.string().trim().min(1),
  bodyText: marketingBodyTextSchema.nullable().optional(),
  replyTo: marketingReplyToSchema.nullable().optional(),
  bodyHtml: z.string().min(1), bodySource: z.string().min(1).optional(),
  consentDefinitionId: z.string().min(1),
  productIds: z.array(z.string().min(1)).default([]),
  layoutId: z.string().min(1).nullable().default(null),
});
export const marketingCampaignScheduleInputSchema = z.object({ campaignId: z.string().min(1), sendAt: z.string().datetime() });
export const marketingCampaignUpdateInputSchema = marketingCampaignCreateInputSchema.extend({ campaignId: z.string().min(1) });
export const marketingCampaignActionInputSchema = z.object({
  campaignId: z.string().min(1),
  action: z.enum(['pause', 'resume', 'cancel', 'draft']),
});
export const marketingCampaignUncertainMarkNotSentInputSchema = z.object({ campaignId: z.string().min(1), action: z.literal('mark_not_sent'), expectedCount: z.number().int().positive() });
export const marketingCampaignUncertainRetryInputSchema = z.object({ campaignId: z.string().min(1), action: z.literal('retry'), expectedCount: z.number().int().positive(), acknowledgeDuplicateRisk: z.literal(true) });
export type MarketingCampaignUncertainInput =
  | z.input<typeof marketingCampaignUncertainMarkNotSentInputSchema>
  | z.input<typeof marketingCampaignUncertainRetryInputSchema>;
export const marketingCampaignUncertainOutputSchema = z.object({
  open: z.number().int().nonnegative(),
  closed: z.number().int().nonnegative(),
  byCause: z.record(z.number().int().nonnegative()),
  oldestUncertainAt: z.string().datetime().nullable(),
  autoCloseAt: z.string().datetime().nullable(),
  feedback: z.object({ subscriptionConfirmed: z.boolean(), backlog: z.number().int().nonnegative(), deadLetters: z.number().int().nonnegative() }),
  retry: z.object({
    eligible: z.number().int().nonnegative(),
    candidates: z.number().int().nonnegative(),
    availableAt: z.string().datetime().nullable(),
    blockedBy: marketingUncertainGateSchema.nullable(),
  }),
});
export const marketingCampaignUncertainResolveOutputSchema = z.object({ affected: z.number().int().nonnegative(), remaining: z.number().int().nonnegative() });
export const marketingAudiencePreviewInputSchema = z.object({
  audience: contactCampaignAudienceInputSchema.optional(),
  consentDefinitionId: z.string().min(1),
  productIds: z.array(z.string().min(1)).default([]),
});
export const marketingAudiencePreviewOutputSchema = z.union([contactAudiencePreviewSchema, z.object({ count: z.number().int().nonnegative() })]);
export const marketingCampaignAudienceInputSchema = z.object({ campaignId: z.string().min(1), audience: contactCampaignAudienceInputSchema });
export type MarketingCampaignAudienceInput = z.input<typeof marketingCampaignAudienceInputSchema>;
export const marketingCampaignOutputSchema = z.object({ campaign: campaignSchema });
export const marketingCampaignDetailOutputSchema = z.object({
  campaign: z.union([campaignWithoutStatisticsSchema, campaignSchema.extend({ engagement: campaignEngagementStatsSchema, queued: z.number().int().nonnegative().default(0), unresolved: z.number().int().nonnegative().default(0), results: campaignResultsSchema.default({ candidates: 0, waiting: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, bounced: 0, complained: 0, unresolved: 0 }) })]),
});
export const marketingCampaignsOutputSchema = z.object({
  campaigns: z.array(z.union([campaignWithoutStatisticsSchema, campaignSchema.extend({ engagement: campaignEngagementStatsSchema, queued: z.number().int().nonnegative().default(0), unresolved: z.number().int().nonnegative().default(0), results: campaignResultsSchema.default({ candidates: 0, waiting: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, bounced: 0, complained: 0, unresolved: 0 }) })])),
});
export const marketingCampaignTestOutputSchema = z.object({ sent: z.literal(true) });
export const marketingDocumentsOutputSchema = z.object({ documents: z.array(tenantDocumentSchema) });
export const marketingDocumentDetailOutputSchema = z.object({
  document: tenantDocumentSchema,
  versions: z.array(tenantDocumentVersionSchema),
});
export const marketingDocumentCreateInputSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(1),
  content: z.string().trim().min(1),
});
export const marketingDocumentUpdateInputSchema = z.object({
  documentId: z.string().min(1), title: z.string().trim().min(1), content: z.string().trim().min(1),
});
export const marketingDocumentPublishInputSchema = z.object({ documentId: z.string().min(1) });
export const marketingLayoutsOutputSchema = z.object({ layouts: z.array(emailLayoutSchema) });
export const marketingLayoutOutputSchema = z.object({ layout: emailLayoutSchema });
export const marketingLayoutSaveInputSchema = z.object({
  layoutId: z.string().min(1).optional(), name: z.string().trim().min(1), bodyHtml: z.string().min(1),
});
export const marketingSnsInboxOutputSchema = z.object({ receipts: z.array(marketingSnsReceiptSchema) });
export const marketingSnsRetryInputSchema = z.object({ inboxId: z.string().min(1) });
export const marketingSnsRetryOutputSchema = z.object({ retried: z.literal(true) });
export const marketingWorkerOutputSchema = z.object({
  campaignsDispatched: z.number(),
  retentionTenantsProcessed: z.number(),
  identityChecksPerformed: z.number(),
  reputationAlertsSent: z.number(),
  tenantErrors: z.array(z.object({ tenantId: z.string(), step: z.string(), code: z.string(), message: z.string() })).optional(),
});
export const marketingSesSettingsOutputSchema = z.object({
  settings: tenantSesSettingsSchema.nullable(),
  credentialsConfigured: z.boolean(),
  smtpConfigured: z.boolean(),
  resendConfigured: z.boolean(),
  platformPool: z.object({ used: z.number().int().nonnegative(), limit: z.literal(1000) }),
  webhookUrl: z.string().url().nullable(),
  webhookEndpointStale: z.boolean(),
  lastSnsDelivery: snsWebhookDeliverySchema.nullable(),
});
export const marketingReputationOutputSchema = emailReputationSchema;
export const marketingSesSettingsUpdateInputSchema = z.object({
  replyTo: marketingReplyToSchema.nullable().optional(),
  fromAddress: z.string().email(),
  fromName: z.string().refine(isValidSenderFromName, 'Invalid sender display name').transform((value) => value.trim()),
  identity: z.string().trim().min(1),
  configurationSet: z.string().trim().min(1).nullable(),
  snsTopicArn: z.string().trim().min(1).nullable(),
  trackingEnabled: z.boolean(),
  autoPauseOnCritical: z.boolean(),
  footerLegalName: z.string(),
  footerAddress: z.string(),
});
export const marketingSesIdentityStartInputSchema = z.object({
  kind: z.enum(['domain', 'email']),
});
export const marketingSesIdentityStartOutputSchema = z.object({
  identity: z.string().min(1),
  kind: z.enum(['domain', 'email']),
  records: z.array(z.object({
    name: z.string().min(1),
    type: z.literal('CNAME'),
    value: z.string().min(1),
  })),
});
export const marketingSesIdentitiesOutputSchema = z.object({
  identities: z.array(z.object({
    identity: z.string().min(1),
    kind: z.enum(['domain', 'email']),
    verified: z.boolean(),
    dkimVerified: z.boolean(),
  })),
  accessDeniedAction: z.string().min(1).nullable(),
});
export const marketingSesOnboardingStatusSchema = z.object({
  identityVerified: z.boolean(),
  dkimVerified: z.boolean(),
  identityRegressed: z.boolean(),
  records: marketingSesIdentityStartOutputSchema.shape.records,
  configurationSetReady: z.boolean(),
  eventDestinationReady: z.boolean(),
  subscriptionConfirmed: z.boolean(),
  feedbackForwardingDisabled: z.boolean(),
  checklist: z.object({
    credentials: z.boolean(),
    identity: z.boolean(),
    configurationSet: z.boolean(),
    snsSubscription: z.boolean(),
    webhook: z.boolean(),
    footer: z.boolean(),
    productionAccess: z.boolean(),
  }),
});
export const marketingSesProvisionOutputSchema = z.object({
  configurationSet: z.string().min(1),
  topicArn: z.string().min(1),
  subscriptionEndpoint: z.string().min(1),
  subscriptionConfirmed: z.boolean(),
  feedbackForwardingDisabled: z.boolean(),
});
export const marketingSesSimulatorOutputSchema = z.object({
  messageId: z.string().min(1),
  webhookVerifiedAt: z.string().datetime().nullable(),
  waitingForWebhook: z.boolean(),
});
export const marketingSuppressionCreateInputSchema = z.object({ email: z.string().email(), sourceRef: z.string().min(1).nullable().default(null) });
export const marketingSuppressionsOutputSchema = z.object({ suppressions: z.array(suppressionSchema), nextCursor: z.string().nullable() });
export const marketingSuppressionOutputSchema = z.object({ suppression: suppressionSchema });
export const emailSendsOutputSchema = z.object({
  sends: z.array(emailSendProjectionSchema),
  nextCursor: z.string().nullable(),
});
export const emailSendDetailOutputSchema = z.object({
  send: emailSendProjectionSchema,
  events: z.array(emailEventSchema),
});
export const memberEmailSendsOutputSchema = z.object({ sends: z.array(emailSendProjectionSchema) });
export const emailSendsExportOutputSchema = emailSendExportFileSchema;
export const emailSendsQuerySchema = emailSendListQuerySchema;
export const emailSendsExportQuerySchema = emailSendExportQuerySchema;
export const schedulerRunsQuerySchema = schedulerRunListQuerySchema;
export const tenantSchedulerRunsOutputSchema = z.object({
  items: z.array(schedulerRunTenantItemSchema),
  summary: schedulerRunTenantSummarySchema,
  nextCursor: z.string().nullable(),
});
export const tenantSchedulerRunOutputSchema = schedulerRunTenantItemSchema;
export const globalSchedulerRunsOutputSchema = z.object({
  runs: z.array(schedulerRunSchema),
  nextCursor: z.string().nullable(),
});
export const globalSchedulerRunOutputSchema = z.object({
  run: schedulerRunSchema,
  tenants: z.array(schedulerRunTenantSchema),
});
export type MarketingConsentDefinitionCreateInput = z.input<typeof marketingConsentDefinitionCreateInputSchema>;
export type MarketingCampaignCreateInput = z.input<typeof marketingCampaignCreateInputSchema>;
export type MarketingCampaignScheduleInput = z.input<typeof marketingCampaignScheduleInputSchema>;
export type MarketingCampaignUpdateInput = z.input<typeof marketingCampaignUpdateInputSchema>;
export type MarketingCampaignActionInput = z.input<typeof marketingCampaignActionInputSchema>;
export type MarketingAudiencePreviewInput = z.input<typeof marketingAudiencePreviewInputSchema>;
export type MarketingConsentDefinitionUpdateInput = z.input<typeof marketingConsentDefinitionUpdateInputSchema>;
export type MarketingDocumentCreateInput = z.input<typeof marketingDocumentCreateInputSchema>;
export type MarketingDocumentUpdateInput = z.input<typeof marketingDocumentUpdateInputSchema>;
export type MarketingDocumentPublishInput = z.input<typeof marketingDocumentPublishInputSchema>;
export type MarketingLayoutSaveInput = z.input<typeof marketingLayoutSaveInputSchema>;
export type MarketingSesSettingsUpdateInput = z.input<typeof marketingSesSettingsUpdateInputSchema>;
export type MarketingSesIdentityStartInput = z.input<typeof marketingSesIdentityStartInputSchema>;
export type MarketingSuppressionCreateInput = z.input<typeof marketingSuppressionCreateInputSchema>;
export type EmailSendsQueryInput = z.input<typeof emailSendsQuerySchema>;
export type EmailSendsExportQueryInput = z.input<typeof emailSendsExportQuerySchema>;
export type SchedulerRunsQueryInput = z.input<typeof schedulerRunsQuerySchema>;

export const authSendLogLatestQuerySchema = z.object({
  tenant: z.string().trim().min(1).max(120),
  kind: z.literal('magic-link'),
  since: z.string().datetime({ offset: true }),
}).strict();

export const ownSignInMailLatestQuerySchema = authSendLogLatestQuerySchema.pick({ since: true });

export const authSendLogLatestOutputSchema = z.object({
  status: z.enum(['queued', 'sent', 'failed']),
  kind: z.literal('magic-link'),
  queuedAt: z.string().datetime({ offset: true }),
  settledAt: z.string().datetime({ offset: true }).nullable(),
}).strict();

/**
 * Every route carries its HTTP method so clients can discriminate reads from
 * writes at the type level (CQRS partition). Safe GETs are queries; unsafe
 * verbs are commands. `core/client` brands its call surface from these methods.
 */
export const API_ROUTES = {
  ...META_CAPI_ROUTES,
  operatorTenantProvision: { method: 'POST', path: '/api/internal/tenants/provision' },
  operatorErasureBackfill: { method: 'POST', path: '/api/internal/erasure/backfill-addresses' },
  operatorTenantReadiness: { method: 'GET', path: '/api/internal/tenants/:slug/readiness' },
  secretFingerprints: { method: 'GET', path: '/api/internal/secret-fingerprints' },
  ...ORGANIZATION_ROUTES,
  ...SIGN_IN_CLIENT_ROUTES,
  ...SIGN_IN_CLIENT_ACTIVATION_ROUTES,
  ...PLATFORM_SIGN_IN_CLIENT_ROUTES,
  activitySummary: { method: 'GET', path: '/api/reports/activity-summary' },
  memberActivity: { method: 'GET', path: '/api/reports/member-activity' },
  ...MARKETING_CONTACT_ROUTES,
  ...MARKETING_SIGNUP_ROUTES,
  ...SURVEY_ROUTES,
  ...LIST_LAYOUT_ROUTES,
  ...PUSH_DEVICE_ROUTES,
  ...SALES_LINK_ROUTES,
  ...ORDER_VERIFICATION_ROUTES,
  ...ORDER_FULFILMENT_ROUTES,
  ...STAFF_REFUND_ROUTES,
  ...SUBSCRIPTION_CANCELLATION_ROUTES,
  ...ORDER_CHANGE_ROUTES,
  ...CROSS_BORDER_VAT_ROUTES,
  ...BUYER_TIMELINE_ROUTES,
  ...SHIPX_ROUTES,
  ...FURGONETKA_ROUTES,

  health: { method: 'GET', path: '/api/health' },
  healthLive: { method: 'GET', path: '/api/health/live' },
  healthReady: { method: 'GET', path: '/api/health/ready' },
  healthDeep: { method: 'GET', path: '/api/health/deep' },
  emailDispatch: { method: 'POST', path: '/api/internal/dispatch-email' },
  autoInvoiceDispatch: { method: 'POST', path: '/api/internal/dispatch-auto-invoices' },
  tenantDomainDispatch: { method: 'POST', path: '/api/internal/domain-check' },
  ksefDispatch: { method: 'POST', path: '/api/internal/dispatch-ksef' },
  smokeTenantReseed: { method: 'POST', path: '/api/internal/reseed-acme' },
  sanitizeStagingSecrets: { method: 'POST', path: '/api/internal/sanitize-staging-secrets' },
  authSendLogLatest: { method: 'GET', path: '/api/internal/auth-send-log/latest' },
  publicOrderQr: { method: 'GET', path: '/api/public/orders/qr/:token' },
  publicOffer: { method: 'GET', path: '/api/public/offer' },
  publicNavigation: { method: 'GET', path: '/api/public/navigation' },
  publicSurfaces: { method: 'GET', path: '/api/public/surfaces' },
  publicCourseStructure: { method: 'GET', path: '/api/public/courses/:courseId/structure' },
  publicSpaceFeed: { method: 'GET', path: '/api/public/spaces/:spaceId/feed' },
  publicSpaceThread: { method: 'GET', path: '/api/public/spaces/:spaceId/posts/:postId' },
  publicSpaceEvents: { method: 'GET', path: '/api/public/spaces/:spaceId/events' },
  publicSpaceEvent: { method: 'GET', path: '/api/public/spaces/:spaceId/events/:eventId' },
  publicImageAsset: { method: 'GET', path: '/api/public/assets/:kind/:file' },
  publicCheckoutSessionStatus: { method: 'GET', path: '/api/public/checkout/session-status' },
  publicPaymentConfig: { method: 'GET', path: '/api/public/payment-config' },
  publicParcelLocker: { method: 'GET', path: '/api/public/parcel-lockers/:code' },
  stripeTestRemove: { method: 'POST', path: '/api/integrations/stripe/test-mode/remove' },
  stripeTestSession: { method: 'POST', path: '/api/checkout/stripe-test-session' },
  checkoutTestTokenMint: { method: 'POST', path: '/api/checkout/test-purchase-token' },
  checkoutTestTokenRedeem: { method: 'POST', path: '/api/public/checkout/test-purchase' },
  checkoutBillingLookup: { method: 'POST', path: '/api/public/checkout/billing-lookup' },
  checkoutSession: { method: 'POST', path: '/api/public/checkout/session' },
  checkoutInlineRetire: { method: 'POST', path: '/api/public/checkout/inline-retire' },
  couponCheckoutValidation: { method: 'POST', path: '/api/public/checkout/coupon' },
  termsConsent: { method: 'POST', path: '/api/public/terms-consent' },
  authConfig: { method: 'GET', path: '/api/public/auth-config' },
  authResolve: { method: 'POST', path: '/api/public/auth-resolve' },
  me: { method: 'GET', path: '/api/me' },
  meProfile: { method: 'POST', path: '/api/me/profile' },
  avatarUpload: { method: 'POST', path: '/api/me/avatar/upload' },
  avatarComplete: { method: 'POST', path: '/api/me/avatar/complete' },
  avatarRemove: { method: 'POST', path: '/api/me/avatar/remove' },
  accountSessions: { method: 'GET', path: '/api/me/sessions' },
  ownSignInMailLatest: { method: 'GET', path: '/api/me/sign-in-mail/latest' },
  accountSessionRevoke: { method: 'POST', path: '/api/me/sessions/revoke' },
  accountSessionsRevokeOthers: { method: 'POST', path: '/api/me/sessions/revoke-others' },
  accountEmailChangeRequest: { method: 'POST', path: '/api/me/email-change' },
  accountEmailChangeConfirm: { method: 'POST', path: '/api/public/account/email-change/confirm' },
  memberBillingOrders: { method: 'GET', path: '/api/me/billing-orders' },
  memberDataExport: { method: 'GET', path: '/api/me/data-export' },
  memberErasureRequest: { method: 'GET', path: '/api/me/erasure-request' },
  memberErasureRequestCreate: { method: 'POST', path: '/api/me/erasure-request' },
  memberErasureRequestCancel: { method: 'DELETE', path: '/api/me/erasure-request' },
  tenants: { method: 'GET', path: '/api/tenants' },
  tenantsCreate: { method: 'POST', path: '/api/tenants' },
  products: { method: 'GET', path: '/api/products' },
  productsCreate: { method: 'POST', path: '/api/products' },
  productsUpdate: { method: 'POST', path: '/api/products/update' },
  productsPublish: { method: 'POST', path: '/api/products/publish' },
  productsUnpublish: { method: 'POST', path: '/api/products/unpublish' },
  productsDelete: { method: 'POST', path: '/api/products/delete' },
  productsAccessItems: { method: 'POST', path: '/api/products/access-items' },
  productsAccessIssues: { method: 'GET', path: '/api/products/access-issues' },
  productPricesCreate: { method: 'POST', path: '/api/products/prices' },
  productPriceDeactivate: { method: 'POST', path: '/api/products/prices/deactivate' },
  productPrices: { method: 'GET', path: '/api/products/:productId/prices' },
  productStock: { method: 'GET', path: '/api/products/:productId/stock' },
  productStockEnable: { method: 'POST', path: '/api/products/stock/enable' },
  productStockAdjust: { method: 'POST', path: '/api/products/stock/adjust' },
  productStockThreshold: { method: 'POST', path: '/api/products/stock/threshold' },
  orders: { method: 'GET', path: '/api/orders' },
  ordersReconciliation: { method: 'GET', path: '/api/orders/reconciliation' },
  paymentEventRejections: { method: 'GET', path: '/api/orders/rejected-payments' },
  order: { method: 'GET', path: '/api/orders/:orderId' },
  orderBillingLookup: { method: 'POST', path: '/api/orders/:orderId/billing-details/lookup' },
  orderBillingCorrection: { method: 'POST', path: '/api/orders/:orderId/billing-details' },
  invoiceIssue: { method: 'POST', path: '/api/orders/:orderId/invoice' },
  invoiceSend: { method: 'POST', path: '/api/orders/:orderId/invoice/send' },
  invoicePreview: { method: 'GET', path: '/api/orders/:orderId/invoice/preview' },
  invoicePreviewPdf: { method: 'GET', path: '/api/orders/:orderId/invoice/preview/pdf' },
  invoiceRefresh: { method: 'POST', path: '/api/invoices/:invoiceId/refresh' },
  invoiceDownload: { method: 'GET', path: '/api/invoices/:invoiceId/download' },
  invoiceUpoDownload: { method: 'GET', path: '/api/invoices/:invoiceId/upo' },
  memberInvoiceDownload: { method: 'GET', path: '/api/me/invoices/:invoiceId/download' },
  ordersExport: { method: 'GET', path: '/api/orders/export' },
  consumerSalesSummary: { method: 'GET', path: '/api/orders/consumer-sales-summary' },
  salesSummary: { method: 'GET', path: '/api/sales/summary' },
  couponStats: { method: 'GET', path: '/api/coupons' },
  couponOptions: { method: 'GET', path: '/api/coupons/options' },
  couponStatsDetail: { method: 'GET', path: '/api/coupons/:couponId' },
  couponsCreate: { method: 'POST', path: '/api/coupons' },
  couponArchive: { method: 'POST', path: '/api/coupons/archive' },
  couponStatsExport: { method: 'GET', path: '/api/coupons/export' },
  courses: { method: 'GET', path: '/api/courses' },
  coursesArchive: { method: 'POST', path: '/api/courses/archive' },
  coursesRestore: { method: 'POST', path: '/api/courses/restore' },
  coursesCreate: { method: 'POST', path: '/api/courses' },
  coursesUpdate: { method: 'POST', path: '/api/courses/update' },
  coursesHistory: { method: 'GET', path: '/api/courses/history' },
  coursesHistoryVersion: { method: 'GET', path: '/api/courses/history/version' },
  coursesHistoryRestore: { method: 'POST', path: '/api/courses/history/restore' },
  modules: { method: 'GET', path: '/api/modules' },
  modulesCreate: { method: 'POST', path: '/api/modules' },
  modulesUpdate: { method: 'POST', path: '/api/modules/update' },
  modulesAttach: { method: 'POST', path: '/api/modules/attach' },
  modulesDetach: { method: 'POST', path: '/api/modules/detach' },
  lessons: { method: 'GET', path: '/api/lessons' },
  lessonsCreate: { method: 'POST', path: '/api/lessons' },
  lessonsUpdate: { method: 'POST', path: '/api/lessons/update' },
  lessonReferences: { method: 'GET', path: '/api/lessons/references' },
  lessonsDelete: { method: 'DELETE', path: '/api/lessons/:lessonId' },
  lessonAttachments: { method: 'GET', path: '/api/lessons/:lessonId/attachments' },
  lessonAttachmentUpload: { method: 'POST', path: '/api/lessons/:lessonId/attachments/upload' },
  lessonAttachmentComplete: { method: 'POST', path: '/api/lessons/:lessonId/attachments/:attachmentId/complete' },
  lessonAttachmentDelete: { method: 'DELETE', path: '/api/lessons/:lessonId/attachments/:attachmentId' },
  downloadCopies: { method: 'GET', path: '/api/download-copies' },
  productDownloadAssets: { method: 'GET', path: '/api/products/:productId/downloads' },
  productDownloadUpload: { method: 'POST', path: '/api/products/:productId/downloads/upload' },
  productDownloadComplete: { method: 'POST', path: '/api/products/:productId/downloads/:assetId/complete' },
  productDownloadDelete: { method: 'DELETE', path: '/api/products/:productId/downloads/:assetId' },
  courseCoverUpload: { method: 'POST', path: '/api/image-assets/course-cover/upload' },
  courseCoverComplete: { method: 'POST', path: '/api/image-assets/course-cover/complete' },
  productCoverUpload: { method: 'POST', path: '/api/image-assets/product-cover/upload' },
  productCoverComplete: { method: 'POST', path: '/api/image-assets/product-cover/complete' },
  productImageUpload: { method: 'POST', path: '/api/image-assets/product-image/upload' },
  productImageComplete: { method: 'POST', path: '/api/image-assets/product-image/complete' },
  brandingAssetUpload: { method: 'POST', path: '/api/image-assets/branding/upload' },
  brandingAssetComplete: { method: 'POST', path: '/api/image-assets/branding/complete' },
  studentCourses: { method: 'GET', path: '/api/student/courses' },
  studentCourseStructure: { method: 'GET', path: '/api/student/courses/:courseId/structure' },
  lessonEditionMark: { method: 'POST', path: '/api/courses/history/edition/mark' },
  lessonEditionUnmark: { method: 'POST', path: '/api/courses/history/edition/unmark' },
  studentLessonEditions: { method: 'GET', path: '/api/student/lessons/:lessonId/editions' },
  studentLessonEdition: { method: 'GET', path: '/api/student/lessons/:lessonId/editions/:number' },
  studentLesson: { method: 'GET', path: '/api/student/lessons/:lessonId' },
  studentLessonAttachments: { method: 'GET', path: '/api/student/lessons/:lessonId/attachments' },
  studentLessonAttachmentDownload: { method: 'GET', path: '/api/student/lessons/:lessonId/attachments/:attachmentId/download' },
  studentLessonPlayback: { method: 'GET', path: '/api/student/lessons/:lessonId/playback' },
  studentLessonComplete: { method: 'POST', path: '/api/student/lessons/complete' },
  studentLessonUncomplete: { method: 'POST', path: '/api/student/lessons/uncomplete' },
  studentLessonNext: { method: 'GET', path: '/api/student/lessons/next' },
  studentLastViewed: { method: 'POST', path: '/api/student/progress/last-viewed' },
  studentProgress: { method: 'GET', path: '/api/student/progress' },
  postsCreate: { method: 'POST', path: '/api/posts' },
  postsPin: { method: 'POST', path: '/api/posts/pin' },
  postsReport: { method: 'POST', path: '/api/posts/report' },
  postsUpdate: { method: 'POST', path: '/api/posts/update' },
  postsPurge: { method: 'DELETE', path: '/api/posts/:postId/permanent' },
  postsDelete: { method: 'DELETE', path: '/api/posts/:postId' },
  discussion: { method: 'GET', path: '/api/discussion' },
  discussionThread: { method: 'GET', path: '/api/discussion/threads/:postId' },
  threadSubscribe: { method: 'POST', path: '/api/discussion/subscribe' },
  threadMute: { method: 'POST', path: '/api/discussion/mute' },
  postsSearch: { method: 'GET', path: '/api/posts/search' },
  postsReact: { method: 'POST', path: '/api/posts/react' },
  postsUnreact: { method: 'POST', path: '/api/posts/unreact' },
  reports: { method: 'GET', path: '/api/reports' },
  reportResolve: { method: 'POST', path: '/api/reports/resolve' },
  spaces: { method: 'GET', path: '/api/spaces' },
  spacesStaff: { method: 'GET', path: '/api/spaces/staff' },
  spacesCreate: { method: 'POST', path: '/api/spaces' },
  spacesUpdate: { method: 'POST', path: '/api/spaces/update' },
  spacesArchive: { method: 'POST', path: '/api/spaces/archive' },
  spacesDelete: { method: 'DELETE', path: '/api/spaces/:spaceId' },
  spaceFeed: { method: 'GET', path: '/api/spaces/:spaceId/feed' },
  spaceFollow: { method: 'POST', path: '/api/spaces/follow' },
  spaceUnfollow: { method: 'POST', path: '/api/spaces/unfollow' },
  spaceSeen: { method: 'POST', path: '/api/spaces/:spaceId/seen' },
  eventsBySpace: { method: 'GET', path: '/api/spaces/:spaceId/events' },
  eventsCreate: { method: 'POST', path: '/api/events' },
  eventsUpdate: { method: 'POST', path: '/api/events/update' },
  eventRsvp: { method: 'POST', path: '/api/events/rsvp' },
  eventIcs: { method: 'GET', path: '/api/events/:eventId/ics' },
  eventGet: { method: 'GET', path: '/api/events/:eventId' },
  eventsDelete: { method: 'DELETE', path: '/api/events/:eventId' },
  notifications: { method: 'GET', path: '/api/notifications' },
  notificationRead: { method: 'POST', path: '/api/notifications/read' },
  notificationsReadAll: { method: 'POST', path: '/api/notifications/read-all' },
  notificationsUnread: { method: 'GET', path: '/api/notifications/unread-count' },
  notificationsStream: { method: 'GET', path: '/api/notifications/stream' },
  messagesList: { method: 'GET', path: '/api/messages' },
  messagesStart: { method: 'POST', path: '/api/messages/start' },
  messagesSend: { method: 'POST', path: '/api/messages/send' },
  messagesRead: { method: 'POST', path: '/api/messages/read' },
  messagesBlock: { method: 'POST', path: '/api/messages/block' },
  messagesUnblock: { method: 'POST', path: '/api/messages/unblock' },
  messagesReport: { method: 'POST', path: '/api/messages/report' },
  messagesUnread: { method: 'GET', path: '/api/messages/unread-count' },
  messagesThread: { method: 'GET', path: '/api/messages/:conversationId' },
  dmReports: { method: 'GET', path: '/api/dm-reports' },
  dmReportResolve: { method: 'POST', path: '/api/dm-reports/resolve' },
  devGrant: { method: 'POST', path: '/api/dev/grant' },
  memberNavigation: { method: 'GET', path: '/api/member/navigation' },
  memberHomeFeed: { method: 'GET', path: '/api/member/home-feed' },
  memberUpcomingEvents: { method: 'GET', path: '/api/member/upcoming-events' },
  myProducts: { method: 'GET', path: '/api/my/products' },
  memberProductDownload: { method: 'GET', path: '/api/my/products/:productId/downloads/:assetId' },
  members: { method: 'GET', path: '/api/members' },
  memberCreate: { method: 'POST', path: '/api/members' },
  memberErasureRequests: { method: 'GET', path: '/api/members/erasure-requests' },
  memberErasureReject: {
    method: 'POST',
    path: '/api/members/erasure-requests/:requestId/reject',
  },
  membersExport: { method: 'GET', path: '/api/members/export' },
  memberGrants: { method: 'GET', path: '/api/members/:memberId/grants' },
  memberCommerce: { method: 'GET', path: '/api/members/:memberId/commerce' },
  memberTimeline: { method: 'GET', path: '/api/members/:memberId/timeline' },
  memberLearningSummary: { method: 'GET', path: '/api/members/:memberId/learning-summary' },
  memberProgressReset: { method: 'POST', path: '/api/members/:memberId/progress-reset' },
  memberRemove: { method: 'DELETE', path: '/api/members/:memberId' },
  memberBan: { method: 'POST', path: '/api/members/ban' },
  memberEmailChange: { method: 'POST', path: '/api/members/email-change' },
  memberAccessTransfer: { method: 'POST', path: '/api/members/access-transfer' },
  impersonationStart: { method: 'POST', path: '/api/impersonation/start' },
  impersonationStop: { method: 'POST', path: '/api/impersonation/stop' },
  tenantAuditEvents: { method: 'GET', path: '/api/tenant/audit-events' },
  grantsCreate: { method: 'POST', path: '/api/grants' },
  grantRevoke: { method: 'DELETE', path: '/api/grants/:grantId' },
  devSimulatePurchase: { method: 'POST', path: '/api/dev/simulate-purchase' },
  devSubscriptionSimulateCycle: { method: 'POST', path: '/api/dev/subscriptions/simulate-cycle' },
  devSubscriptionSimulateFailure: { method: 'POST', path: '/api/dev/subscriptions/simulate-failure' },
  devMagicLink: { method: 'GET', path: '/api/dev/magic-link' },
  devEmail: { method: 'GET', path: '/api/dev/email' },
  apiKeys: { method: 'GET', path: '/api/api-keys' },
  apiKeysCreate: { method: 'POST', path: '/api/api-keys' },
  apiKeyRevoke: { method: 'DELETE', path: '/api/api-keys/:id' },
  apiKeysShopManagement: { method: 'GET', path: '/api/api-keys/shop-management' },
  apiKeysShopManagementCreate: { method: 'POST', path: '/api/api-keys/shop-management' },
  apiKeysShopManagementRevoke: { method: 'DELETE', path: '/api/api-keys/shop-management/:id' },
  apiKeysShopManagementPurge: { method: 'POST', path: '/api/api-keys/shop-management/purge' },
  apiKeysShopManagementEvents: { method: 'GET', path: '/api/api-keys/shop-management/events' },
  apiKeysApplication: { method: 'GET', path: '/api/api-keys/application' },
  apiKeysApplicationCreate: { method: 'POST', path: '/api/api-keys/application' },
  apiKeysApplicationRevoke: { method: 'DELETE', path: '/api/api-keys/application/:id' },
  changeProposals: { method: 'GET', path: '/api/change-proposals' },
  changeProposalSummary: { method: 'GET', path: '/api/change-proposals/summary' },
  changeProposal: { method: 'GET', path: '/api/change-proposals/:id' },
  changeProposalReject: { method: 'POST', path: '/api/change-proposals/:id/reject' },
  changeProposalApprove: { method: 'POST', path: '/api/change-proposals/:id/approve' },
  changeProposalImage: { method: 'GET', path: '/api/change-proposals/:id/assets/:digest' },
  changeProposalFile: { method: 'GET', path: '/api/change-proposals/:id/files/:fileId' },
  changeProposalGroup: { method: 'GET', path: '/api/change-proposals/groups/:id' },
  changeProposalGroupApprove: { method: 'POST', path: '/api/change-proposals/groups/:id/approve' },
  changeProposalGroupReject: { method: 'POST', path: '/api/change-proposals/groups/:id/reject' },
  apiKeyImportAudit: { method: 'GET', path: '/api/api-keys/:id/import-audit' },
  tenantSecrets: { method: 'GET', path: '/api/tenant-secrets' },
  tenantSecretSet: { method: 'POST', path: '/api/tenant-secrets' },
  tenantSecretDelete: { method: 'DELETE', path: '/api/tenant-secrets/:key' },
  integrationTest: { method: 'POST', path: '/api/integrations/test' },
  telemetryStore: { method: 'GET', path: '/api/integrations/telemetry' },
  telemetryConnect: { method: 'POST', path: '/api/integrations/telemetry/connect' },
  telemetryProbe: { method: 'POST', path: '/api/integrations/telemetry/probe' },
  telemetryDisconnect: { method: 'POST', path: '/api/integrations/telemetry/disconnect' },
  storageProbe: { method: 'POST', path: '/api/integrations/storage/probe' },
  storageConfigure: { method: 'POST', path: '/api/integrations/storage/configure' },
  stripeProbePermissions: { method: 'POST', path: '/api/integrations/stripe/probe' },
  stripeConfigure: { method: 'POST', path: '/api/integrations/stripe/configure' },
  ifirmaTestConnection: { method: 'POST', path: '/api/integrations/ifirma/test' },
  ksefTestConnection: { method: 'POST', path: '/api/integrations/ksef/test' },
  bunnyVideos: { method: 'GET', path: '/api/integrations/bunny/videos' },
  bunnyTestConnection: { method: 'POST', path: '/api/integrations/bunny/test' },
  stripeWebhook: { method: 'POST', path: '/api/webhooks/stripe/:tenantId' },
  organizationStripeWebhook: { method: 'POST', path: '/api/webhooks/stripe-organization/:organizationId' },
  adoptStripeSubscription: { method: 'POST', path: '/api/subscriptions/adopt' },
  listStripeSubscriptions: { method: 'GET', path: '/api/subscriptions/stripe' },
  m2mAdoptStripeSubscription: { method: 'POST', path: '/api/m2m/subscriptions/adopt' },
  m2mListStripeSubscriptions: { method: 'GET', path: '/api/m2m/subscriptions/stripe' },
  m2mEnroll: { method: 'POST', path: '/api/m2m/enroll' },
  m2mEntitlementCheck: { method: 'POST', path: '/api/m2m/entitlements/check' },
  m2mTransactionalMessagesCreate: { method: 'POST', path: '/api/m2m/transactional/messages' },
  m2mTransactionalMessage: { method: 'GET', path: '/api/m2m/transactional/messages/:id' },
  m2mImportValidate: { method: 'POST', path: '/api/m2m/import/validate' },
  m2mImportCourses: { method: 'POST', path: '/api/m2m/import/courses' },
  m2mImportModules: { method: 'POST', path: '/api/m2m/import/modules' },
  m2mImportLessons: { method: 'POST', path: '/api/m2m/import/lessons' },
  m2mImportProducts: { method: 'POST', path: '/api/m2m/import/products' },
  m2mImportMembers: { method: 'POST', path: '/api/m2m/import/members' },
  m2mImportGrants: { method: 'POST', path: '/api/m2m/import/grants' },
  m2mImportProgress: { method: 'POST', path: '/api/m2m/import/progress' },
  m2mImportRedirects: { method: 'POST', path: '/api/m2m/import/redirects' },
  marketingMessagesCreate: { method: 'POST', path: '/api/m2m/marketing/messages' },
  marketingMessages: { method: 'GET', path: '/api/m2m/marketing/messages' },
  marketingMessage: { method: 'GET', path: '/api/m2m/marketing/messages/:id' },
  marketingEligibility: { method: 'GET', path: '/api/m2m/marketing/eligibility' },
  marketingConsents: { method: 'POST', path: '/api/m2m/marketing/consents' },
  marketingSuppressions: { method: 'GET', path: '/api/m2m/marketing/suppressions' },
  marketingSuppressionsCreate: { method: 'POST', path: '/api/m2m/marketing/suppressions' },
  marketingTemplates: { method: 'GET', path: '/api/m2m/marketing/templates' },
  marketingTick: { method: 'POST', path: '/api/internal/marketing/tick' },
  marketingConsentDefinitions: { method: 'GET', path: '/api/marketing/consent-definitions' },
  marketingConsentDefinitionsCreate: { method: 'POST', path: '/api/marketing/consent-definitions' },
  marketingConsentDefinition: { method: 'GET', path: '/api/marketing/consent-definitions/:id' },
  marketingConsentDefinitionUpdate: { method: 'POST', path: '/api/marketing/consent-definitions/update' },
  marketingCampaigns: { method: 'GET', path: '/api/marketing/campaigns' },
  marketingCampaignsCreate: { method: 'POST', path: '/api/marketing/campaigns' },
  marketingCampaignSchedule: { method: 'POST', path: '/api/marketing/campaigns/schedule' },
  marketingCampaignUpdate: { method: 'POST', path: '/api/marketing/campaigns/update' },
  marketingCampaignAction: { method: 'POST', path: '/api/marketing/campaigns/action' },
  marketingCampaignTest: { method: 'POST', path: '/api/marketing/campaigns/test' },
  marketingCampaignAudience: { method: 'POST', path: '/api/marketing/campaigns/audience' },
  marketingAudiencePreview: { method: 'POST', path: '/api/marketing/audience-preview' },
  marketingCampaign: { method: 'GET', path: '/api/marketing/campaigns/:id' },
  marketingCampaignUncertain: { method: 'GET', path: '/api/marketing/campaigns/:id/uncertain' },
  marketingCampaignUncertainResolve: { method: 'POST', path: '/api/marketing/campaigns/:id/uncertain' },
  marketingCampaignUncertainRetry: { method: 'POST', path: '/api/marketing/campaigns/:id/uncertain/retry' },
  marketingDocuments: { method: 'GET', path: '/api/marketing/documents' },
  marketingDocumentsCreate: { method: 'POST', path: '/api/marketing/documents' },
  marketingDocument: { method: 'GET', path: '/api/marketing/documents/:id' },
  marketingDocumentUpdate: { method: 'POST', path: '/api/marketing/documents/update' },
  marketingDocumentPublish: { method: 'POST', path: '/api/marketing/documents/publish' },
  marketingLayouts: { method: 'GET', path: '/api/marketing/layouts' },
  marketingLayoutsSave: { method: 'POST', path: '/api/marketing/layouts' },
  marketingSnsInbox: { method: 'GET', path: '/api/marketing/sns-inbox' },
  marketingSnsRetry: { method: 'POST', path: '/api/marketing/sns-inbox/retry' },
  marketingWorker: { method: 'GET', path: '/api/internal/marketing/tick' },
  marketingSesSettings: { method: 'GET', path: '/api/marketing/ses-settings' },
  marketingSesSettingsUpdate: { method: 'POST', path: '/api/marketing/ses-settings' },
  marketingSesOnboarding: { method: 'POST', path: '/api/marketing/ses-onboarding/poll' },
  marketingSesIdentities: { method: 'GET', path: '/api/marketing/ses-onboarding/identities' },
  marketingSesIdentityStart: { method: 'POST', path: '/api/marketing/ses-onboarding/identity' },
  marketingSesProvision: { method: 'POST', path: '/api/marketing/ses-onboarding/infrastructure' },
  marketingSesSimulator: { method: 'POST', path: '/api/marketing/ses-onboarding/simulator' },
  marketingReputation: { method: 'GET', path: '/api/marketing/reputation' },
  marketingStaffSuppressions: { method: 'GET', path: '/api/marketing/suppressions' },
  marketingStaffSuppressionsCreate: { method: 'POST', path: '/api/marketing/suppressions' },
  emailSends: { method: 'GET', path: '/api/marketing/sends' },
  emailSendsExport: { method: 'GET', path: '/api/marketing/sends/export' },
  emailSend: { method: 'GET', path: '/api/marketing/sends/:kind/:id' },
  tenantSchedulerRuns: { method: 'GET', path: '/api/marketing/scheduler-runs' },
  tenantSchedulerRun: { method: 'GET', path: '/api/marketing/scheduler-runs/:id' },
  globalSchedulerRuns: { method: 'GET', path: '/api/internal/scheduler-runs' },
  globalSchedulerRun: { method: 'GET', path: '/api/internal/scheduler-runs/:id' },
  memberEmailSends: { method: 'GET', path: '/api/members/:id/emails' },
  tenantTeam: { method: 'GET', path: '/api/tenant/team' },
  tenantTeamAdd: { method: 'POST', path: '/api/tenant/team' },
  tenantTeamRemove: { method: 'POST', path: '/api/tenant/team/remove' },
  tenantSettings: { method: 'GET', path: '/api/tenant/settings' },
  memberSettings: { method: 'GET', path: '/api/member/settings' },
  tenantRouting: { method: 'GET', path: '/api/tenant/routing' },
  tenantRedirects: { method: 'GET', path: '/api/tenant/redirects' },
  tenantRedirectCreate: { method: 'POST', path: '/api/tenant/redirects' },
  tenantRedirectUpdate: { method: 'POST', path: '/api/tenant/redirects/update' },
  tenantRedirectDelete: { method: 'POST', path: '/api/tenant/redirects/remove' },
  tenantDomainAdd: { method: 'POST', path: '/api/tenant/domains' },
  tenantDomainCheck: { method: 'POST', path: '/api/tenant/domains/check' },
  tenantDomainStorageCorsCheck: { method: 'POST', path: '/api/tenant/domains/storage-cors/check' },
  tenantDomainRemove: { method: 'POST', path: '/api/tenant/domains/remove' },
  surfaceAssignments: { method: 'GET', path: '/api/tenant/surfaces' },
  surfaceAssignmentSet: { method: 'POST', path: '/api/tenant/surfaces' },
  surfaceAssignmentClear: { method: 'POST', path: '/api/tenant/surfaces/clear' },
  tenantSettingsUpdate: { method: 'POST', path: '/api/tenant/settings' },
  supportMessage: { method: 'POST', path: '/api/support/message' },
  platformDataReset: { method: 'POST', path: '/api/platform/data-reset' },
  onboarding: { method: 'GET', path: '/api/onboarding' },
  onboardingDismiss: { method: 'POST', path: '/api/onboarding/dismiss' },
  onboardingSetup: { method: 'GET', path: '/api/onboarding/setup' },
} as const;

export type HttpMethod = (typeof API_ROUTES)[keyof typeof API_ROUTES]['method'];
export type ReadMethod = Extract<HttpMethod, 'GET'>;
export type WriteMethod = Exclude<HttpMethod, ReadMethod>;

export const API_PATHS = {
  publicMetaCapiConsent: API_ROUTES.publicMetaCapiConsent.path,
  metaCapiEvents: API_ROUTES.metaCapiEvents.path,
  metaCapiConsents: API_ROUTES.metaCapiConsents.path,
  withdrawMetaCapiConsent: API_ROUTES.withdrawMetaCapiConsent.path,
  directSalesLinkCheckout: API_ROUTES.directSalesLinkCheckout.path,
  listSalesLinks: API_ROUTES.listSalesLinks.path,
  verifyOrder: API_ROUTES.verifyOrder.path,
  issueOrderLine: API_ROUTES.issueOrderLine.path,
  shipOrder: API_ROUTES.shipOrder.path,
  correctOrderPersonalization: API_ROUTES.correctOrderPersonalization.path,
  correctOrderDelivery: API_ROUTES.correctOrderDelivery.path,
  ordersPackingList: API_ROUTES.ordersPackingList.path,
  orderRefundPreview: API_ROUTES.orderRefundPreview.path,
  orderRefundCreate: API_ROUTES.orderRefundCreate.path,
  orderShipAnyway: API_ROUTES.orderShipAnyway.path,
  orderChanges: API_ROUTES.orderChanges.path,
  ossThresholdCounter: API_ROUTES.ossThresholdCounter.path,
  orderVatDecision: API_ROUTES.orderVatDecision.path,
  orderTimeline: API_ROUTES.orderTimeline.path,
  contactTimeline: API_ROUTES.contactTimeline.path,
  orderNoteAdd: API_ROUTES.orderNoteAdd.path,
  contactNoteAdd: API_ROUTES.contactNoteAdd.path,
  shipxShipment: API_ROUTES.shipxShipment.path,
  shipmentTrackingHistory: API_ROUTES.shipmentTrackingHistory.path,
  shipxRefresh: API_ROUTES.shipxRefresh.path,
  shipxCreate: API_ROUTES.shipxCreate.path,
  shipxDiscard: API_ROUTES.shipxDiscard.path,
  shipxLabel: API_ROUTES.shipxLabel.path,
  shipxSettings: API_ROUTES.shipxSettings.path,
  shipxConfigure: API_ROUTES.shipxConfigure.path,
  getSalesLink: API_ROUTES.getSalesLink.path,
  createSalesLink: API_ROUTES.createSalesLink.path,
  updateSalesLink: API_ROUTES.updateSalesLink.path,
  deleteSalesLink: API_ROUTES.deleteSalesLink.path,
  getPublicSalesLink: API_ROUTES.getPublicSalesLink.path,
  listSurveys: API_ROUTES.listSurveys.path,
  getSurvey: API_ROUTES.getSurvey.path,
  createSurvey: API_ROUTES.createSurvey.path,
  updateSurvey: API_ROUTES.updateSurvey.path,
  deleteSurvey: API_ROUTES.deleteSurvey.path,
  getSurveyResults: API_ROUTES.getSurveyResults.path,
  exportSurveyResponses: API_ROUTES.exportSurveyResponses.path,
  getPublicSurvey: API_ROUTES.getPublicSurvey.path,
  submitSurvey: API_ROUTES.submitSurvey.path,
  previewSurveyEnding: API_ROUTES.previewSurveyEnding.path,
  getListLayout: API_ROUTES.getListLayout.path,
  saveListLayout: API_ROUTES.saveListLayout.path,
  resetListLayout: API_ROUTES.resetListLayout.path,
  registerPushDevice: API_ROUTES.registerPushDevice.path,
  removePushDevice: API_ROUTES.removePushDevice.path,

  operatorTenantProvision: API_ROUTES.operatorTenantProvision.path,
  operatorErasureBackfill: API_ROUTES.operatorErasureBackfill.path,
  operatorTenantReadiness: API_ROUTES.operatorTenantReadiness.path,
  secretFingerprints: API_ROUTES.secretFingerprints.path,
  activitySummary: API_ROUTES.activitySummary.path,
  memberActivity: API_ROUTES.memberActivity.path,
  listMarketingSignupForms: API_ROUTES.listMarketingSignupForms.path,
  createMarketingSignupForm: API_ROUTES.createMarketingSignupForm.path,
  getMarketingSignupForm: API_ROUTES.getMarketingSignupForm.path,
  updateMarketingSignupForm: API_ROUTES.updateMarketingSignupForm.path,
  submitMarketingSignupForm: API_ROUTES.submitMarketingSignupForm.path,
  listMarketingContacts: API_ROUTES.listMarketingContacts.path,
  m2mListMarketingContacts: API_ROUTES.m2mListMarketingContacts.path,
  exportMarketingContacts: API_ROUTES.exportMarketingContacts.path,
  m2mExportMarketingContacts: API_ROUTES.m2mExportMarketingContacts.path,
  upsertMarketingContact: API_ROUTES.upsertMarketingContact.path,
  m2mUpsertMarketingContact: API_ROUTES.m2mUpsertMarketingContact.path,
  getMarketingContact: API_ROUTES.getMarketingContact.path,
  m2mGetMarketingContact: API_ROUTES.m2mGetMarketingContact.path,
  updateMarketingContact: API_ROUTES.updateMarketingContact.path,
  m2mUpdateMarketingContact: API_ROUTES.m2mUpdateMarketingContact.path,
  archiveMarketingContact: API_ROUTES.archiveMarketingContact.path,
  m2mArchiveMarketingContact: API_ROUTES.m2mArchiveMarketingContact.path,
  restoreMarketingContact: API_ROUTES.restoreMarketingContact.path,
  m2mRestoreMarketingContact: API_ROUTES.m2mRestoreMarketingContact.path,
  listMarketingLists: API_ROUTES.listMarketingLists.path,
  m2mListMarketingLists: API_ROUTES.m2mListMarketingLists.path,
  createMarketingList: API_ROUTES.createMarketingList.path,
  m2mCreateMarketingList: API_ROUTES.m2mCreateMarketingList.path,
  getMarketingList: API_ROUTES.getMarketingList.path,
  m2mGetMarketingList: API_ROUTES.m2mGetMarketingList.path,
  updateMarketingList: API_ROUTES.updateMarketingList.path,
  m2mUpdateMarketingList: API_ROUTES.m2mUpdateMarketingList.path,
  archiveMarketingList: API_ROUTES.archiveMarketingList.path,
  m2mArchiveMarketingList: API_ROUTES.m2mArchiveMarketingList.path,
  addMarketingListContacts: API_ROUTES.addMarketingListContacts.path,
  m2mAddMarketingListContacts: API_ROUTES.m2mAddMarketingListContacts.path,
  removeMarketingListContacts: API_ROUTES.removeMarketingListContacts.path,
  m2mRemoveMarketingListContacts: API_ROUTES.m2mRemoveMarketingListContacts.path,
  previewMarketingList: API_ROUTES.previewMarketingList.path,
  m2mPreviewMarketingList: API_ROUTES.m2mPreviewMarketingList.path,
  getMarketingListContacts: API_ROUTES.getMarketingListContacts.path,
  m2mGetMarketingListContacts: API_ROUTES.m2mGetMarketingListContacts.path,
  createMarketingContactImport: API_ROUTES.createMarketingContactImport.path,
  m2mCreateMarketingContactImport: API_ROUTES.m2mCreateMarketingContactImport.path,
  appendMarketingContactImportRows: API_ROUTES.appendMarketingContactImportRows.path,
  m2mAppendMarketingContactImportRows: API_ROUTES.m2mAppendMarketingContactImportRows.path,
  validateMarketingContactImport: API_ROUTES.validateMarketingContactImport.path,
  m2mValidateMarketingContactImport: API_ROUTES.m2mValidateMarketingContactImport.path,
  commitMarketingContactImport: API_ROUTES.commitMarketingContactImport.path,
  m2mCommitMarketingContactImport: API_ROUTES.m2mCommitMarketingContactImport.path,
  getMarketingContactImport: API_ROUTES.getMarketingContactImport.path,
  m2mGetMarketingContactImport: API_ROUTES.m2mGetMarketingContactImport.path,
  getMarketingContactImportRows: API_ROUTES.getMarketingContactImportRows.path,
  m2mGetMarketingContactImportRows: API_ROUTES.m2mGetMarketingContactImportRows.path,
  retryMarketingContactImport: API_ROUTES.retryMarketingContactImport.path,
  m2mRetryMarketingContactImport: API_ROUTES.m2mRetryMarketingContactImport.path,
  cancelMarketingContactImport: API_ROUTES.cancelMarketingContactImport.path,
  m2mCancelMarketingContactImport: API_ROUTES.m2mCancelMarketingContactImport.path,
  importMarketingSuppressions: API_ROUTES.importMarketingSuppressions.path,
  m2mImportMarketingSuppressions: API_ROUTES.m2mImportMarketingSuppressions.path,
  processMarketingContactImport: API_ROUTES.processMarketingContactImport.path,
  m2mProcessMarketingContactImport: API_ROUTES.m2mProcessMarketingContactImport.path,
  syncMarketingMemberContacts: API_ROUTES.syncMarketingMemberContacts.path,
  m2mSyncMarketingMemberContacts: API_ROUTES.m2mSyncMarketingMemberContacts.path,
  marketingContactImportUpload: API_ROUTES.marketingContactImportUpload.path,
  marketingContactImportPreview: API_ROUTES.marketingContactImportPreview.path,
  marketingImportsTick: API_ROUTES.marketingImportsTick.path,

  health: API_ROUTES.health.path,
  healthLive: API_ROUTES.healthLive.path,
  healthReady: API_ROUTES.healthReady.path,
  healthDeep: API_ROUTES.healthDeep.path,
  emailDispatch: API_ROUTES.emailDispatch.path,
  autoInvoiceDispatch: API_ROUTES.autoInvoiceDispatch.path,
  ksefDispatch: API_ROUTES.ksefDispatch.path,
  publicOrderQr: API_ROUTES.publicOrderQr.path,
  publicOffer: API_ROUTES.publicOffer.path,
  publicNavigation: API_ROUTES.publicNavigation.path,
  publicSurfaces: API_ROUTES.publicSurfaces.path,
  publicCourseStructure: API_ROUTES.publicCourseStructure.path,
  publicSpaceFeed: API_ROUTES.publicSpaceFeed.path,
  publicSpaceThread: API_ROUTES.publicSpaceThread.path,
  publicSpaceEvents: API_ROUTES.publicSpaceEvents.path,
  publicSpaceEvent: API_ROUTES.publicSpaceEvent.path,
  publicImageAsset: API_ROUTES.publicImageAsset.path,
  publicCheckoutSessionStatus: API_ROUTES.publicCheckoutSessionStatus.path,
  publicPaymentConfig: API_ROUTES.publicPaymentConfig.path,
  publicParcelLocker: API_ROUTES.publicParcelLocker.path,
  stripeTestRemove: API_ROUTES.stripeTestRemove.path,
  stripeTestSession: API_ROUTES.stripeTestSession.path,
  checkoutTestTokenMint: API_ROUTES.checkoutTestTokenMint.path,
  checkoutTestTokenRedeem: API_ROUTES.checkoutTestTokenRedeem.path,
  checkoutBillingLookup: API_ROUTES.checkoutBillingLookup.path,
  checkoutSession: API_ROUTES.checkoutSession.path,
  checkoutInlineRetire: API_ROUTES.checkoutInlineRetire.path,
  couponCheckoutValidation: API_ROUTES.couponCheckoutValidation.path,
  termsConsent: API_ROUTES.termsConsent.path,
  authConfig: API_ROUTES.authConfig.path,
  authResolve: API_ROUTES.authResolve.path,
  me: API_ROUTES.me.path,
  meProfile: API_ROUTES.meProfile.path,
  avatarUpload: API_ROUTES.avatarUpload.path,
  avatarComplete: API_ROUTES.avatarComplete.path,
  avatarRemove: API_ROUTES.avatarRemove.path,
  accountSessions: API_ROUTES.accountSessions.path,
  ownSignInMailLatest: API_ROUTES.ownSignInMailLatest.path,
  accountSessionRevoke: API_ROUTES.accountSessionRevoke.path,
  accountSessionsRevokeOthers: API_ROUTES.accountSessionsRevokeOthers.path,
  accountEmailChangeRequest: API_ROUTES.accountEmailChangeRequest.path,
  accountEmailChangeConfirm: API_ROUTES.accountEmailChangeConfirm.path,
  memberBillingOrders: API_ROUTES.memberBillingOrders.path,
  memberDataExport: API_ROUTES.memberDataExport.path,
  memberErasureRequest: API_ROUTES.memberErasureRequest.path,
  tenants: API_ROUTES.tenants.path,
  products: API_ROUTES.products.path,
  productsUpdate: API_ROUTES.productsUpdate.path,
  productsPublish: API_ROUTES.productsPublish.path,
  productsUnpublish: API_ROUTES.productsUnpublish.path,
  productsDelete: API_ROUTES.productsDelete.path,
  productsAccessItems: API_ROUTES.productsAccessItems.path,
  productsAccessIssues: API_ROUTES.productsAccessIssues.path,
  productPricesCreate: API_ROUTES.productPricesCreate.path,
  productPriceDeactivate: API_ROUTES.productPriceDeactivate.path,
  productPrices: API_ROUTES.productPrices.path,
  productStock: API_ROUTES.productStock.path,
  productStockEnable: API_ROUTES.productStockEnable.path,
  productStockAdjust: API_ROUTES.productStockAdjust.path,
  productStockThreshold: API_ROUTES.productStockThreshold.path,
  orders: API_ROUTES.orders.path,
  ordersReconciliation: API_ROUTES.ordersReconciliation.path,
  paymentEventRejections: API_ROUTES.paymentEventRejections.path,
  order: API_ROUTES.order.path,
  orderBillingLookup: API_ROUTES.orderBillingLookup.path,
  orderBillingCorrection: API_ROUTES.orderBillingCorrection.path,
  invoiceIssue: API_ROUTES.invoiceIssue.path,
  invoiceSend: API_ROUTES.invoiceSend.path,
  invoicePreview: API_ROUTES.invoicePreview.path,
  invoicePreviewPdf: API_ROUTES.invoicePreviewPdf.path,
  invoiceRefresh: API_ROUTES.invoiceRefresh.path,
  invoiceDownload: API_ROUTES.invoiceDownload.path,
  invoiceUpoDownload: API_ROUTES.invoiceUpoDownload.path,
  memberInvoiceDownload: API_ROUTES.memberInvoiceDownload.path,
  ordersExport: API_ROUTES.ordersExport.path,
  consumerSalesSummary: API_ROUTES.consumerSalesSummary.path,
  salesSummary: API_ROUTES.salesSummary.path,
  couponStats: API_ROUTES.couponStats.path,
  couponOptions: API_ROUTES.couponOptions.path,
  couponStatsDetail: API_ROUTES.couponStatsDetail.path,
  couponsCreate: API_ROUTES.couponsCreate.path,
  couponArchive: API_ROUTES.couponArchive.path,
  couponStatsExport: API_ROUTES.couponStatsExport.path,
  courses: API_ROUTES.courses.path,
  coursesArchive: API_ROUTES.coursesArchive.path,
  coursesRestore: API_ROUTES.coursesRestore.path,
  coursesUpdate: API_ROUTES.coursesUpdate.path,
  coursesHistory: API_ROUTES.coursesHistory.path,
  coursesHistoryVersion: API_ROUTES.coursesHistoryVersion.path,
  coursesHistoryRestore: API_ROUTES.coursesHistoryRestore.path,
  modules: API_ROUTES.modules.path,
  modulesCreate: API_ROUTES.modulesCreate.path,
  modulesUpdate: API_ROUTES.modulesUpdate.path,
  modulesAttach: API_ROUTES.modulesAttach.path,
  modulesDetach: API_ROUTES.modulesDetach.path,
  lessons: API_ROUTES.lessons.path,
  lessonsCreate: API_ROUTES.lessonsCreate.path,
  lessonsUpdate: API_ROUTES.lessonsUpdate.path,
  lessonReferences: API_ROUTES.lessonReferences.path,
  lessonsDelete: API_ROUTES.lessonsDelete.path,
  lessonAttachments: API_ROUTES.lessonAttachments.path,
  lessonAttachmentUpload: API_ROUTES.lessonAttachmentUpload.path,
  lessonAttachmentComplete: API_ROUTES.lessonAttachmentComplete.path,
  lessonAttachmentDelete: API_ROUTES.lessonAttachmentDelete.path,
  downloadCopies: API_ROUTES.downloadCopies.path,
  productDownloadAssets: API_ROUTES.productDownloadAssets.path,
  productDownloadUpload: API_ROUTES.productDownloadUpload.path,
  productDownloadComplete: API_ROUTES.productDownloadComplete.path,
  productDownloadDelete: API_ROUTES.productDownloadDelete.path,
  courseCoverUpload: API_ROUTES.courseCoverUpload.path,
  courseCoverComplete: API_ROUTES.courseCoverComplete.path,
  productCoverUpload: API_ROUTES.productCoverUpload.path,
  productCoverComplete: API_ROUTES.productCoverComplete.path,
  productImageUpload: API_ROUTES.productImageUpload.path,
  productImageComplete: API_ROUTES.productImageComplete.path,
  brandingAssetUpload: API_ROUTES.brandingAssetUpload.path,
  brandingAssetComplete: API_ROUTES.brandingAssetComplete.path,
  studentCourses: API_ROUTES.studentCourses.path,
  studentCourseStructure: API_ROUTES.studentCourseStructure.path,
  lessonEditionMark: API_ROUTES.lessonEditionMark.path,
  lessonEditionUnmark: API_ROUTES.lessonEditionUnmark.path,
  studentLessonEditions: API_ROUTES.studentLessonEditions.path,
  studentLessonEdition: API_ROUTES.studentLessonEdition.path,
  studentLesson: API_ROUTES.studentLesson.path,
  studentLessonAttachments: API_ROUTES.studentLessonAttachments.path,
  studentLessonAttachmentDownload: API_ROUTES.studentLessonAttachmentDownload.path,
  studentLessonPlayback: API_ROUTES.studentLessonPlayback.path,
  studentLessonComplete: API_ROUTES.studentLessonComplete.path,
  studentLessonUncomplete: API_ROUTES.studentLessonUncomplete.path,
  studentLessonNext: API_ROUTES.studentLessonNext.path,
  studentLastViewed: API_ROUTES.studentLastViewed.path,
  studentProgress: API_ROUTES.studentProgress.path,
  postsCreate: API_ROUTES.postsCreate.path,
  postsPin: API_ROUTES.postsPin.path,
  postsReport: API_ROUTES.postsReport.path,
  postsUpdate: API_ROUTES.postsUpdate.path,
  postsPurge: API_ROUTES.postsPurge.path,
  postsDelete: API_ROUTES.postsDelete.path,
  discussion: API_ROUTES.discussion.path,
  discussionThread: API_ROUTES.discussionThread.path,
  threadSubscribe: API_ROUTES.threadSubscribe.path,
  threadMute: API_ROUTES.threadMute.path,
  postsSearch: API_ROUTES.postsSearch.path,
  postsReact: API_ROUTES.postsReact.path,
  postsUnreact: API_ROUTES.postsUnreact.path,
  reports: API_ROUTES.reports.path,
  reportResolve: API_ROUTES.reportResolve.path,
  spaces: API_ROUTES.spaces.path,
  spacesStaff: API_ROUTES.spacesStaff.path,
  spacesUpdate: API_ROUTES.spacesUpdate.path,
  spacesArchive: API_ROUTES.spacesArchive.path,
  spacesDelete: API_ROUTES.spacesDelete.path,
  spaceFeed: API_ROUTES.spaceFeed.path,
  spaceFollow: API_ROUTES.spaceFollow.path,
  spaceUnfollow: API_ROUTES.spaceUnfollow.path,
  spaceSeen: API_ROUTES.spaceSeen.path,
  eventsBySpace: API_ROUTES.eventsBySpace.path,
  eventsCreate: API_ROUTES.eventsCreate.path,
  eventsUpdate: API_ROUTES.eventsUpdate.path,
  eventRsvp: API_ROUTES.eventRsvp.path,
  eventIcs: API_ROUTES.eventIcs.path,
  eventGet: API_ROUTES.eventGet.path,
  notifications: API_ROUTES.notifications.path,
  notificationRead: API_ROUTES.notificationRead.path,
  notificationsReadAll: API_ROUTES.notificationsReadAll.path,
  notificationsUnread: API_ROUTES.notificationsUnread.path,
  notificationsStream: API_ROUTES.notificationsStream.path,
  messagesList: API_ROUTES.messagesList.path,
  messagesStart: API_ROUTES.messagesStart.path,
  messagesSend: API_ROUTES.messagesSend.path,
  messagesRead: API_ROUTES.messagesRead.path,
  messagesBlock: API_ROUTES.messagesBlock.path,
  messagesUnblock: API_ROUTES.messagesUnblock.path,
  messagesReport: API_ROUTES.messagesReport.path,
  messagesUnread: API_ROUTES.messagesUnread.path,
  messagesThread: API_ROUTES.messagesThread.path,
  dmReports: API_ROUTES.dmReports.path,
  dmReportResolve: API_ROUTES.dmReportResolve.path,
  devGrant: API_ROUTES.devGrant.path,
  memberNavigation: API_ROUTES.memberNavigation.path,
  memberHomeFeed: API_ROUTES.memberHomeFeed.path,
  memberUpcomingEvents: API_ROUTES.memberUpcomingEvents.path,
  myProducts: API_ROUTES.myProducts.path,
  memberProductDownload: API_ROUTES.memberProductDownload.path,
  members: API_ROUTES.members.path,
  memberCreate: API_ROUTES.memberCreate.path,
  memberErasureRequests: API_ROUTES.memberErasureRequests.path,
  memberErasureReject: API_ROUTES.memberErasureReject.path,
  membersExport: API_ROUTES.membersExport.path,
  memberGrants: API_ROUTES.memberGrants.path,
  memberCommerce: API_ROUTES.memberCommerce.path,
  subscriptionCancelPreview: API_ROUTES.subscriptionCancelPreview.path,
  subscriptionCancellationCreate: API_ROUTES.subscriptionCancellationCreate.path,
  subscriptionCancellations: API_ROUTES.subscriptionCancellations.path,
  memberTimeline: API_ROUTES.memberTimeline.path,
  memberLearningSummary: API_ROUTES.memberLearningSummary.path,
  memberProgressReset: API_ROUTES.memberProgressReset.path,
  memberRemove: API_ROUTES.memberRemove.path,
  memberBan: API_ROUTES.memberBan.path,
  memberEmailChange: API_ROUTES.memberEmailChange.path,
  memberAccessTransfer: API_ROUTES.memberAccessTransfer.path,
  impersonationStart: API_ROUTES.impersonationStart.path,
  impersonationStop: API_ROUTES.impersonationStop.path,
  tenantAuditEvents: API_ROUTES.tenantAuditEvents.path,
  memberEmailSends: API_ROUTES.memberEmailSends.path,
  grantsCreate: API_ROUTES.grantsCreate.path,
  grantRevoke: API_ROUTES.grantRevoke.path,
  devSimulatePurchase: API_ROUTES.devSimulatePurchase.path,
  devSubscriptionSimulateCycle: API_ROUTES.devSubscriptionSimulateCycle.path,
  devSubscriptionSimulateFailure: API_ROUTES.devSubscriptionSimulateFailure.path,
  devMagicLink: API_ROUTES.devMagicLink.path,
  devEmail: API_ROUTES.devEmail.path,
  apiKeys: API_ROUTES.apiKeys.path,
  apiKeyRevoke: API_ROUTES.apiKeyRevoke.path,
  apiKeysShopManagement: API_ROUTES.apiKeysShopManagement.path,
  apiKeysShopManagementRevoke: API_ROUTES.apiKeysShopManagementRevoke.path,
  apiKeysShopManagementPurge: API_ROUTES.apiKeysShopManagementPurge.path,
  apiKeysShopManagementEvents: API_ROUTES.apiKeysShopManagementEvents.path,
  apiKeysApplication: API_ROUTES.apiKeysApplication.path,
  apiKeysApplicationRevoke: API_ROUTES.apiKeysApplicationRevoke.path,
  changeProposals: API_ROUTES.changeProposals.path,
  changeProposalSummary: API_ROUTES.changeProposalSummary.path,
  changeProposal: API_ROUTES.changeProposal.path,
  changeProposalReject: API_ROUTES.changeProposalReject.path,
  changeProposalApprove: API_ROUTES.changeProposalApprove.path,
  changeProposalImage: API_ROUTES.changeProposalImage.path,
  changeProposalFile: API_ROUTES.changeProposalFile.path,
  changeProposalGroup: API_ROUTES.changeProposalGroup.path,
  changeProposalGroupApprove: API_ROUTES.changeProposalGroupApprove.path,
  changeProposalGroupReject: API_ROUTES.changeProposalGroupReject.path,
  apiKeyImportAudit: API_ROUTES.apiKeyImportAudit.path,
  tenantSecrets: API_ROUTES.tenantSecrets.path,
  tenantSecretDelete: API_ROUTES.tenantSecretDelete.path,
  integrationTest: API_ROUTES.integrationTest.path,
  telemetryStore: API_ROUTES.telemetryStore.path,
  telemetryConnect: API_ROUTES.telemetryConnect.path,
  telemetryProbe: API_ROUTES.telemetryProbe.path,
  telemetryDisconnect: API_ROUTES.telemetryDisconnect.path,
  storageProbe: API_ROUTES.storageProbe.path,
  storageConfigure: API_ROUTES.storageConfigure.path,
  stripeProbePermissions: API_ROUTES.stripeProbePermissions.path,
  stripeConfigure: API_ROUTES.stripeConfigure.path,
  ifirmaTestConnection: API_ROUTES.ifirmaTestConnection.path,
  ksefTestConnection: API_ROUTES.ksefTestConnection.path,
  bunnyVideos: API_ROUTES.bunnyVideos.path,
  bunnyTestConnection: API_ROUTES.bunnyTestConnection.path,
  stripeWebhook: API_ROUTES.stripeWebhook.path,
  organizationStripeWebhook: API_ROUTES.organizationStripeWebhook.path,
  adoptStripeSubscription: API_ROUTES.adoptStripeSubscription.path,
  listStripeSubscriptions: API_ROUTES.listStripeSubscriptions.path,
  m2mAdoptStripeSubscription: API_ROUTES.m2mAdoptStripeSubscription.path,
  m2mListStripeSubscriptions: API_ROUTES.m2mListStripeSubscriptions.path,
  m2mEnroll: API_ROUTES.m2mEnroll.path,
  m2mEntitlementCheck: API_ROUTES.m2mEntitlementCheck.path,
  m2mTransactionalMessagesCreate: API_ROUTES.m2mTransactionalMessagesCreate.path,
  m2mTransactionalMessage: API_ROUTES.m2mTransactionalMessage.path,
  m2mImportValidate: API_ROUTES.m2mImportValidate.path,
  m2mImportCourses: API_ROUTES.m2mImportCourses.path,
  m2mImportModules: API_ROUTES.m2mImportModules.path,
  m2mImportLessons: API_ROUTES.m2mImportLessons.path,
  m2mImportProducts: API_ROUTES.m2mImportProducts.path,
  m2mImportMembers: API_ROUTES.m2mImportMembers.path,
  m2mImportGrants: API_ROUTES.m2mImportGrants.path,
  m2mImportProgress: API_ROUTES.m2mImportProgress.path,
  m2mImportRedirects: API_ROUTES.m2mImportRedirects.path,
  marketingMessagesCreate: API_ROUTES.marketingMessagesCreate.path,
  marketingMessages: API_ROUTES.marketingMessages.path,
  marketingMessage: API_ROUTES.marketingMessage.path,
  marketingEligibility: API_ROUTES.marketingEligibility.path,
  marketingConsents: API_ROUTES.marketingConsents.path,
  marketingSuppressions: API_ROUTES.marketingSuppressions.path,
  marketingSuppressionsCreate: API_ROUTES.marketingSuppressionsCreate.path,
  marketingTemplates: API_ROUTES.marketingTemplates.path,
  marketingTick: API_ROUTES.marketingTick.path,
  marketingConsentDefinitions: API_ROUTES.marketingConsentDefinitions.path,
  marketingConsentDefinition: API_ROUTES.marketingConsentDefinition.path,
  marketingConsentDefinitionUpdate: API_ROUTES.marketingConsentDefinitionUpdate.path,
  marketingCampaigns: API_ROUTES.marketingCampaigns.path,
  marketingCampaignSchedule: API_ROUTES.marketingCampaignSchedule.path,
  marketingCampaignUpdate: API_ROUTES.marketingCampaignUpdate.path,
  marketingCampaignAction: API_ROUTES.marketingCampaignAction.path,
  marketingCampaignTest: API_ROUTES.marketingCampaignTest.path,
  marketingCampaignAudience: API_ROUTES.marketingCampaignAudience.path,
  marketingAudiencePreview: API_ROUTES.marketingAudiencePreview.path,
  marketingCampaign: API_ROUTES.marketingCampaign.path,
  marketingCampaignUncertain: API_ROUTES.marketingCampaignUncertain.path,
  marketingDocuments: API_ROUTES.marketingDocuments.path,
  marketingDocument: API_ROUTES.marketingDocument.path,
  marketingDocumentUpdate: API_ROUTES.marketingDocumentUpdate.path,
  marketingDocumentPublish: API_ROUTES.marketingDocumentPublish.path,
  marketingLayouts: API_ROUTES.marketingLayouts.path,
  marketingSesSettings: API_ROUTES.marketingSesSettings.path,
  marketingSesOnboarding: API_ROUTES.marketingSesOnboarding.path,
  marketingSesIdentities: API_ROUTES.marketingSesIdentities.path,
  marketingSesIdentityStart: API_ROUTES.marketingSesIdentityStart.path,
  marketingSesProvision: API_ROUTES.marketingSesProvision.path,
  marketingSesSimulator: API_ROUTES.marketingSesSimulator.path,
  marketingReputation: API_ROUTES.marketingReputation.path,
  marketingStaffSuppressions: API_ROUTES.marketingStaffSuppressions.path,
  emailSends: API_ROUTES.emailSends.path,
  emailSendsExport: API_ROUTES.emailSendsExport.path,
  emailSend: API_ROUTES.emailSend.path,
  tenantSchedulerRuns: API_ROUTES.tenantSchedulerRuns.path,
  tenantSchedulerRun: API_ROUTES.tenantSchedulerRun.path,
  globalSchedulerRuns: API_ROUTES.globalSchedulerRuns.path,
  globalSchedulerRun: API_ROUTES.globalSchedulerRun.path,
  tenantSettings: API_ROUTES.tenantSettings.path,
  memberSettings: API_ROUTES.memberSettings.path,
  tenantRouting: API_ROUTES.tenantRouting.path,
  tenantTeam: API_ROUTES.tenantTeam.path,
  tenantTeamAdd: API_ROUTES.tenantTeamAdd.path,
  tenantTeamRemove: API_ROUTES.tenantTeamRemove.path,
  tenantRedirects: API_ROUTES.tenantRedirects.path,
  tenantRedirectCreate: API_ROUTES.tenantRedirectCreate.path,
  tenantRedirectUpdate: API_ROUTES.tenantRedirectUpdate.path,
  tenantRedirectDelete: API_ROUTES.tenantRedirectDelete.path,
  tenantDomainDispatch: API_ROUTES.tenantDomainDispatch.path,
  tenantDomainAdd: API_ROUTES.tenantDomainAdd.path,
  tenantDomainCheck: API_ROUTES.tenantDomainCheck.path,
  tenantDomainStorageCorsCheck: API_ROUTES.tenantDomainStorageCorsCheck.path,
  tenantDomainRemove: API_ROUTES.tenantDomainRemove.path,
  surfaceAssignments: API_ROUTES.surfaceAssignments.path,
  surfaceAssignmentSet: API_ROUTES.surfaceAssignmentSet.path,
  surfaceAssignmentClear: API_ROUTES.surfaceAssignmentClear.path,
  tenantSettingsUpdate: API_ROUTES.tenantSettingsUpdate.path,
  supportMessage: API_ROUTES.supportMessage.path,
  platformDataReset: API_ROUTES.platformDataReset.path,
  smokeTenantReseed: API_ROUTES.smokeTenantReseed.path,
  sanitizeStagingSecrets: API_ROUTES.sanitizeStagingSecrets.path,
  authSendLogLatest: API_ROUTES.authSendLogLatest.path,
  onboarding: API_ROUTES.onboarding.path,
  onboardingDismiss: API_ROUTES.onboardingDismiss.path,
  onboardingSetup: API_ROUTES.onboardingSetup.path,
  operatorOrganizationCreate: API_ROUTES.operatorOrganizationCreate.path,
  operatorOrganizationLimits: API_ROUTES.operatorOrganizationLimits.path,
  organizations: API_ROUTES.organizations.path,
  organization: API_ROUTES.organization.path,
  organizationUpdate: API_ROUTES.organizationUpdate.path,
  organizationMembers: API_ROUTES.organizationMembers.path,
  organizationMemberAdd: API_ROUTES.organizationMemberAdd.path,
  organizationMemberRole: API_ROUTES.organizationMemberRole.path,
  organizationMemberRemove: API_ROUTES.organizationMemberRemove.path,
  organizationAuditEvents: API_ROUTES.organizationAuditEvents.path,
  organizationWorkspaces: API_ROUTES.organizationWorkspaces.path,
  organizationWorkspaceLink: API_ROUTES.organizationWorkspaceLink.path,
  organizationWorkspaceUnlink: API_ROUTES.organizationWorkspaceUnlink.path,
  organizationWorkspaceSources: API_ROUTES.organizationWorkspaceSources.path,
  tenantOrganizationUnlink: API_ROUTES.tenantOrganizationUnlink.path,
  organizationWorkspaceSourceSet: API_ROUTES.organizationWorkspaceSourceSet.path,
  organizationWorkspaceInvoicingSourceSet: API_ROUTES.organizationWorkspaceInvoicingSourceSet.path,
  tenantConfigSources: API_ROUTES.tenantConfigSources.path,
  tenantConfigSourceSet: API_ROUTES.tenantConfigSourceSet.path,
  organizationWorkspaceEmailSourceSet: API_ROUTES.organizationWorkspaceEmailSourceSet.path,
  tenantEmailSource: API_ROUTES.tenantEmailSource.path,
  tenantEmailSourceSet: API_ROUTES.tenantEmailSourceSet.path,
  tenantInvoicingSource: API_ROUTES.tenantInvoicingSource.path,
  tenantInvoicingSourceSet: API_ROUTES.tenantInvoicingSourceSet.path,
  tenantStorageSource: API_ROUTES.tenantStorageSource.path,
  organizationStorage: API_ROUTES.organizationStorage.path,
  organizationStorageProbe: API_ROUTES.organizationStorageProbe.path,
  organizationStorageConfigure: API_ROUTES.organizationStorageConfigure.path,
  organizationStripeConfigure: API_ROUTES.organizationStripeConfigure.path,
  organizationStripeStatus: API_ROUTES.organizationStripeStatus.path,
  organizationStripeRemove: API_ROUTES.organizationStripeRemove.path,
  organizationFurgonetkaSettings: API_ROUTES.organizationFurgonetkaSettings.path,
  organizationFurgonetkaConfigure: API_ROUTES.organizationFurgonetkaConfigure.path,
  organizationFurgonetkaServices: API_ROUTES.organizationFurgonetkaServices.path,
  organizationFurgonetkaOAuthStart: API_ROUTES.organizationFurgonetkaOAuthStart.path,
  organizationFurgonetkaOAuthCallback: API_ROUTES.organizationFurgonetkaOAuthCallback.path,
  organizationFurgonetkaDisconnect: API_ROUTES.organizationFurgonetkaDisconnect.path,
  organizationFurgonetkaWebhook: API_ROUTES.organizationFurgonetkaWebhook.path,
  organizationFurgonetkaWebhookRotate: API_ROUTES.organizationFurgonetkaWebhookRotate.path,
  organizationSecrets: API_ROUTES.organizationSecrets.path,
  organizationSecretDelete: API_ROUTES.organizationSecretDelete.path,
} as const;

/**
 * Inbound Stripe webhook, one URL per tenant so the signing secret is resolved
 * from `tenant_secrets`. Stripe (not a first-party client) calls it, so it lives
 * outside the client contract, like the Better Auth handler paths.
 */
export const STRIPE_WEBHOOK_PATH_PATTERN = API_ROUTES.stripeWebhook.path;

/** Header used by non-browser clients (CLI, tests) to select the tenant. */
export const TENANT_HEADER = 'x-tenant';

/** Header carrying a tenant API-key secret for the M2M enroll endpoint. */
export const API_KEY_HEADER = 'x-api-key';
export const SCHEDULER_OPERATOR_SECRET_HEADER = 'x-scheduler-operator-secret';
export const SECRET_FINGERPRINT_READ_SECRET_HEADER = 'x-secret-fingerprint-read-secret';
