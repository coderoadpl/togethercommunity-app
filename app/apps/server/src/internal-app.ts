import { tenantTeamAddSchema, tenantTeamRemoveSchema } from '#core/contract/index.js';
import { listTenantTeam, addTenantAdmin, removeTenantAdmin } from '#core/server/index.js';
import { safeErrorMessage } from '#core/server/log-safety.js';
import { checkCheckoutHandoff, checkSelectedShippingCoupon } from '#core/server/usecases/checkout-selection.js';
import { registerConsumerSalesRoutes } from './consumer-sales-routes.js';
import { registerMetaCapiRoutes } from './meta-capi-routes.js';
import { runMetaCapiDispatch } from './meta-capi-dispatch.js';
import { registerOrderVerificationRoutes } from './order-verification-routes.js';
import { registerOrderFulfilmentRoutes } from './order-fulfilment-routes.js';
import { registerStaffRefundRoutes } from './staff-refund-routes.js';
import { registerBuyerTimelineRoutes } from './buyer-timeline-routes.js';
import { registerOrderChangeRoutes } from './order-change-routes.js';
import { registerAccountEmailChangeRequestRoute } from './account-email-change-routes.js';
import { dispatchFurgonetkaTracking } from '#core/server/usecases/furgonetka-webhook.js';
import { dispatchQueuedShipxTracking } from '#core/server/usecases/shipx.js';
import { registerFurgonetkaWebhookSettings } from './furgonetka-webhook-routes.js';
import { registerFurgonetkaRoutes } from './furgonetka-routes.js';
import { registerFurgonetkaOrderRoutes } from './furgonetka-order-routes.js';
import { registerShipxRoutes } from './shipx-routes.js';
import { registerShipxWebhookSettings } from './shipx-webhook-routes.js';
import { registerSalesLinkRoutes } from './sales-link-routes.js';
import { registerSurveyRoutes } from './survey-routes.js';
import { registerListLayoutRoutes } from './list-layout-routes.js';
import { registerPushDeviceRoutes } from './push-device-routes.js';
import { telemetryStoreInputSchema } from '#core/contract/index.js';
import { campaignWithoutStatistics, sendWithoutEngagement } from '#core/domain/telemetry-report.js';
import { telemetryDeliveryEngagementHidden, telemetryReportsHidden, getTelemetryStore, connectTelemetryStore, probeTelemetryStore, disconnectTelemetryStore } from '#core/server/usecases/telemetry-store.js';
import { registerOperatorTenantRoutes } from './operator-tenant-routes.js';
import { registerSecretFingerprintsRoute } from './secret-fingerprints.js';
import { registerOperatorErasureRoutes } from './operator-erasure-routes.js';
import { registerOperatorOrganizationRoutes, registerOrganizationRoutes } from './organization-routes.js';
import { registerOrganizationStripeRoutes } from './organization-stripe-routes.js';
import { registerOrganizationFurgonetkaRoutes } from './organization-furgonetka-routes.js';
import { registerOrganizationStorageRoutes } from './organization-storage-routes.js';
import { registerWorkspaceEmailSourceRoutes } from './workspace-email-source-routes.js';
import { registerWorkspacePaymentSourceRoutes } from './workspace-payment-source-routes.js';
import { registerWorkspaceInvoicingSourceRoutes } from './workspace-invoicing-source-routes.js';
import { setCookie, deleteCookie } from 'hono/cookie';
import { adoptStripeSubscriptionRequestSchema } from '#core/contract/index.js';
import { listStripeSubscriptionsInputSchema, simulatedShippingDetails } from '#core/domain/index.js';
import { adoptStripeSubscription, listStripeSubscriptions, m2mAdoptStripeSubscription, m2mListStripeSubscriptions } from '#core/server/index.js';
import { registerSessionMarketingSignupRoutes } from './marketing-signup-routes.js';
import { marketingCampaignAudienceInputSchema } from '#core/contract/index.js';
import { setMarketingCampaignAudience, returnMarketingCampaignToDraft } from '#core/server/index.js';
import { marketingSnsRetryInputSchema, API_ROUTES } from '#core/contract/index.js';
import { emailSendPersonContextSchema } from '#core/domain/index.js';
import { listMarketingSnsInbox, retryMarketingSnsInbox } from '#core/server/index.js';
import { registerM2mMarketingContactRoutes, registerSessionMarketingContactRoutes, registerMarketingImportWorkerRoute } from './marketing-contact-routes.js';
import { type Context, type Hono, type HonoRequest } from 'hono';
import { z } from 'zod';

import {
  markLessonEditionInputSchema, unmarkLessonEditionInputSchema,
  API_KEY_HEADER,
  API_PATHS,
  courseArchiveInputSchema,
  courseRestoreInputSchema,
  coursesListQuerySchema,
  productDeleteInputSchema,
  ksefTestConnectionInputSchema,
  apiKeyCreateInputSchema,
  apiKeyRevokeInputSchema,
  apiKeyImportAuditQuerySchema,
  apiKeysShopManagementCreateInputSchema,
  apiKeysShopManagementEventsQuerySchema,
  apiKeysShopManagementRevokeInputSchema,
  authSendLogLatestOutputSchema,
  authSendLogLatestQuerySchema,
  bunnyVideosInputSchema,
  contentVersionRestoreInputSchema,
  couponArchiveRequestSchema,
  couponCreateRequestSchema,
  couponStatsExportQuerySchema,
  couponStatsQuerySchema,
  courseCreateInputSchema,
  courseUpdateInputSchema,
  discussionGetInputSchema,
  discussionThreadGetInputSchema,
  EMAIL_DISPATCH_SECRET_HEADER,
  emailSendsExportQuerySchema,
  emailSendsQuerySchema,
  grantCreateInputSchema,
  grantRevokeInputSchema,
  imageAssetCompleteRequestSchema,
  imageAssetUploadRequestSchema,
  integrationTestInputSchema,
  storageConfigureInputSchema,
  storageProbeInputSchema,
  lastViewedInputSchema,
  lessonCompleteInputSchema,
  lessonAttachmentUploadRequestSchema,
  lessonCreateInputSchema,
  lessonUncompleteInputSchema,
  lessonUpdateInputSchema,
  m2mEnrollRequestSchema,
  marketingAudiencePreviewInputSchema,
  marketingCampaignActionInputSchema,
  marketingCampaignUncertainMarkNotSentInputSchema,
  marketingCampaignUncertainRetryInputSchema,
  marketingCampaignCreateInputSchema,
  marketingCampaignScheduleInputSchema,
  marketingCampaignUpdateInputSchema,
  marketingConsentDefinitionCreateInputSchema,
  marketingConsentDefinitionUpdateInputSchema,
  marketingDocumentCreateInputSchema,
  marketingDocumentPublishInputSchema,
  marketingDocumentUpdateInputSchema,
  marketingLayoutSaveInputSchema,
  marketingSesIdentityStartInputSchema,
  marketingSesSettingsUpdateInputSchema,
  marketingSuppressionCreateInputSchema,
  memberBillingOrdersQuerySchema,
  accountSessionRevokeInputSchema,
  meProfileUpdateInputSchema,
  eventCreateInputSchema,
  eventRefInputSchema,
  eventRsvpInputSchema,
  eventUpdateInputSchema,
  eventsBySpaceInputSchema,
  memberUpcomingEventsInputSchema,
  messagesListInputSchema,
  messagesReadInputSchema,
  messagesBlockInputSchema,
  messagesSendInputSchema,
  messagesStartInputSchema,
  messagesThreadInputSchema,
  memberBanInputSchema,
  memberCreateInputSchema,
  memberHomeFeedGetInputSchema,
  memberProgressResetInputSchema,
  memberErasureRequestCreateInputSchema,
  memberErasureRejectInputSchema,
  memberErasureRequestsQuerySchema,
  memberRemoveInputSchema,
  moduleAttachInputSchema,
  moduleCreateInputSchema,
  moduleDetachInputSchema,
  moduleUpdateInputSchema,
  notificationReadInputSchema,
  notificationsListInputSchema,
  ordersExportQuerySchema,
  ordersReconciliationQuerySchema,
  paymentEventRejectionsQuerySchema,
  postCreateInputSchema,
  postDeleteInputSchema,
  postPinInputSchema,
  postReportInputSchema,
  postReactInputSchema,
  postsSearchInputSchema,
  reportResolveInputSchema,
  dmReportInputSchema,
  dmReportResolveInputSchema,
  dmReportsListInputSchema,
  reportsListInputSchema,
  postUpdateInputSchema,
  productPriceCreateInputSchema,
  productStockAdjustInputSchema,
  productStockEnableInputSchema,
  productStockThresholdInputSchema,
  productPriceDeactivateInputSchema,
  productsAccessItemsInputSchema,
  productsCreateInputSchema,
  productsPublishInputSchema,
  productsUnpublishInputSchema,
  productsUpdateInputSchema,
  productDownloadUploadRequestSchema,
  productDownloadCompleteRequestSchema,
  SCHEDULER_OPERATOR_SECRET_HEADER,
  schedulerRunsQuerySchema,
  simulatePurchaseInputSchema,
  spaceArchiveInputSchema,
  spaceCreateInputSchema,
  spaceDeleteInputSchema,
  spaceFeedGetInputSchema,
  spaceFollowInputSchema,
  spaceSeenInputSchema,
  spaceUpdateInputSchema,
  stripeConfigureInputSchema,
  stripeProbePermissionsInputSchema,
  stripeTestSessionInputSchema,
  checkoutTestTokenMintInputSchema,
  subscriptionSimulateInputSchema,
  supportMessageInputSchema,
  studentLessonPlaybackOutputSchema,
  TENANT_HEADER,
  tenantCreateInputSchema,
  tenantSecretDeleteInputSchema,
  tenantSecretSetInputSchema,
  tenantDomainInputSchema,
  surfaceAssignmentClearSchema,
  surfaceAssignmentSetSchema,
  tenantRedirectsQuerySchema,
  tenantRedirectCreateSchema,
  tenantRedirectDeleteSchema,
  tenantRedirectUpdateSchema,
  tenantSettingsUpdateInputSchema,
  orderBillingCorrectionInputSchema,
  impersonationStartRequestSchema,
  tenantAuditEventsQuerySchema,
  termsConsentRequestSchema,
  capabilitiesForPrincipal,
  platformDataResetInputSchema
} from '#core/contract/index.js';
import {
  devGrantInputSchema,
  apiKeyHasCapability,
  appError,
  DEFAULT_LANGUAGE,
  emailBrandingFrom,
  err,
  forbidden,
  isPlatformOwner,
  internal,
  memberExportFormatSchema,
  notFound,
  ok,
  SMOKE_TENANT_MEMBER_EMAIL,
  tenantNotFound,
  unauthorized,
  validation,
  type EmailBranding,
  type Identity,
  type ImpersonationPrincipal,
  type ImpersonationView,
  type LessonAttachment,
  type LessonAttachmentMetadata,
  type LessonAttachmentView,
  type ProductDownloadAsset,
  type ProductDownloadAssetView,
  type MemberCourseProgress,
  type ProgressView,
  type Result,
  type AppError,
} from '#core/domain/index.js';
import {
  markLessonEdition, unmarkLessonEdition,
  addManualSuppression,
  archiveCoupon,
  attachModuleToCourse,
  beginBrandingAssetUpload,
  beginAvatarUpload,
  beginCourseCoverUpload,
  beginLessonAttachmentUpload,
  beginProductCoverUpload,
  beginProductImageUpload,
  beginProductDownloadUpload,
  authenticateApiKey,
  createSurfaceLinkResolver,
  marketingConfirmationBaseUrl,
  resolveSurfaceOrigin,
  autoIssueOnPayment,
  authorize,
  authorizeRequiredTenant,
  authorizeTenant,
  avatarUrlFor,
  cancelCampaign,
  configureStripe,
  probeStripePermissions,
  removeStripeTestMode,
  createStripeTestSession,
  createCampaign,
  createCoupon,
  createCourse,
  archiveCourse,
  restoreCourse,
  deleteProductDraft,
  createLesson,
  createMarketingConsentDefinition,
  createModule,
  customDomainOrigin,
  createPost,
  createProduct,
  createProductPrice,
  createSesWebhookBaseUrlResolver,
  createSpace,
  createTenant,
  createTenantApiKey,
  createTenantDocument,
  configureStorageConnection,
  completeBrandingAssetUpload,
  completeAvatarUpload,
  completeCourseCoverUpload,
  completeLessonAttachmentUpload,
  completeProductCoverUpload,
  completeProductImageUpload,
  completeProductDownloadUpload,
  deactivateProductPrice,
  deleteLesson,
  deleteLessonAttachment,
  deleteProductDownloadAsset,
  deletePost,
  purgePost,
  deleteSpace,
  deleteTenantSecret,
  detachModuleFromCourse,
  devGrantProduct,
  dismissCreatorOnboarding,
  downloadInvoice,
  downloadInvoiceUpo,
  downloadMemberInvoice,
  editPost,
  enforceTermsConsent,
  exportCouponStats,
  exportEmailSends,
  exportMembers,
  exportMyData,
  requestMyErasure,
  getMyErasureRequest,
  cancelMyErasureRequest,
  listMyAccountSessions,
  revokeMyAccountSession,
  revokeMyOtherAccountSessions,
  updateMyProfile,
  removeAvatar,
  listErasureRequests,
  rejectErasureRequest,
  exportOrders,
  followSpace,
  fulfillStripeWebhook,
  getCampaignWithEngagement,
  getContentHistory,
  getContentVersion,
  getCouponStats,
  getCourseStructureWithAccess,
  getCreatorOnboarding,
  getEmailReputation,
  getEmailSend,
  getGlobalSchedulerRun,
  getMarketingConsentDefinition,
  getMemberCommerceOverview,
  getMemberLearningSummary,
  getMemberHomeFeed,
  getMemberNavigation,
  getNextLesson,
  getOrder,
  getLessonAttachmentDownload,
  getLessonPlayback,
  getProductDownload,
  getProgress,
  getSalesSummary,
  getSchedulerRunForTenant,
  getSpaceFeed,
  getTenantDocument,
  addTenantDomain,
  checkTenantDomain,
  checkTenantDomainStorageCors,
  getTenantRouting,
  removeTenantDomain,
  getSurfaceAssignments,
  setSurfaceAssignment,
  clearSurfaceAssignment,
  resubscribeSesWebhookAfterDomainRemoval,
  getTenantSecretsMasked,
  getTenantSesMarketingSettings,
  getTenantSettings,
  getMemberSettings,
  listTenantRedirects,
  createTenantRedirect,
  updateTenantRedirect,
  deleteTenantRedirect,
  getTenantSetupReadiness,
  toRenderedPublicPost,
  grantProductToMember,
  listBunnyVideos,
  listCampaignsWithEngagement,
  listCouponOptions,
  listCouponStats,
  listCourses,
  listDiscussion,
  getThread,
  listEmailLayouts,
  listEmailSends,
  listGlobalSchedulerRuns,
  listLessonReferences,
  listLessonAttachments,
  listLessons,
  listMarketingConsentDefinitions,
  listMemberBillingOrders,
  listMemberEmailSends,
  listMemberGrants,
  listMemberLessonAttachments,
  listMemberTimeline,
  createMember,
  listMembers,
  listModules,
  listMyCourses,
  listMyProducts,
  listMyTenants,
  listNotifications,
  listOrders,
  listPaidOrdersWithoutGrant,
  listPaymentEventRejections,
  listProductAccessIssues,
  listProductDownloadAssets,
  listDownloadCopies,
  listProductPrices,
  listProductStock,
  getProductStock,
  enableProductStock,
  adjustProductStock,
  setProductStockThreshold,
  reserveCheckoutStock,
  releaseCheckoutStock,
  cleanUpFailedCheckout,
  listDmReports,
  listReports,
  listProducts,
  listSchedulerRunsForTenant,
  listSesIdentities,
  listSpacesForMember,
  listSpacesForStaff,
  listTenantApiKeys,
  listImportAuditForApiKey,
  createShopManagementKey,
  listShopManagementKeys,
  revokeShopManagementKey,
  purgeShopManagementKeys,
  listShopManagementKeyEvents,
  listTenantDocuments,
  m2mEnroll,
  createEvent,
  deleteEvent,
  blockDmParticipant,
  dmUnreadCount,
  getDmConversation,
  getEvent,
  getEventIcs,
  listDmConversations,
  listDmMessages,
  listSpaceEvents,
  listUpcomingEvents,
  rsvpEvent,
  updateEvent,
  markAllNotificationsRead,
  markDmConversationRead,
  markLessonCompleted,
  markNotificationRead,
  markSpaceSeen,
  muteThread,
  sendDmMessage,
  startDmConversation,
  unblockDmParticipant,
  pauseCampaign,
  getCampaignUncertain,
  markCampaignUncertainNotSent,
  retryCampaignUncertain,
  pollSesOnboarding,
  previewMarketingAudience,
  probeStorageConnection,
  provisionSesInfrastructure,
  publishProduct,
  publishTenantDocument,
  mintCheckoutTestToken,
  purgeExpiredCheckoutTestTokens,
  purgeExpiredEmailChangeRequests,
  purgeExpiredRateLimitWindows,
  reactToPost,
  recordCheckoutMarketingConsents,
  refreshInvoiceStatus,
  removeMember,
  reportPost,
  requestInvoice,
  correctInvoiceBilling,
  lookupOrderBilling,
  downloadKsefInvoicePreview,
  previewKsefInvoice,
  sendInvoice,
  resetMemberCourseProgress,
  listTenantAuditEvents,
  resolveIdentity,
  reportDmConversation,
  resolveDmReport,
  startImpersonation,
  stopImpersonation,
  resolveReport,
  resolveTenant,
  restoreContentVersion,
  revokeGrant,
  revokeTenantApiKey,
  saveEmailLayout,
  saveTenantDocumentDraft,
  scheduleCampaign,
  searchPosts,
  sendSesSimulatorTest,
  setMemberBanned,
  changeMemberEmail,
  transferMemberAccess,
  setSpaceArchived,
  setPostPinned,
  sendSupportMessage,
  resetPlatformData,
  reseedSmokeTenant,
  sanitizeStagingSecrets,
  setTenantSecret,
  simulateValidatedPurchase,
  captureCheckoutSelection,
  priceShippedCheckout,
  simulateSubscriptionCycle,
  simulateSubscriptionFailure,
  startSesIdentityVerification,
  subscribeThread,
  testBunnyConnection,
  testIfirmaConnection,
  testIntegration,
  tenantUrl,
  testKsefConnection,
  testSendCampaignToSelf,
  unfollowSpace,
  unmarkLessonCompleted,
  unreactToPost,
  unreadNotificationCount,
  updateCourse,
  updateLastViewed,
  updateLesson,
  updateMarketingCampaign,
  updateMarketingConsentDefinition,
  updateModule,
  updateProductAccessItems,
  unpublishProduct,
  updateProduct,
  updateSpace,
  updateTenantSesMarketingSettings,
  updateTenantSettings,
  validateCheckoutSelection,
  validateCouponForCheckout,
  validateTermsConsent,
  buildCheckoutConsentCapture,
  resolveCheckoutInvoiceRequest,
  FREE_CHECKOUT_CRON_TICK_MAX_JOBS,
  FREE_CHECKOUT_TICK_BUDGET_MS,
  ORDER_REFUND_CRON_TICK_MAX_JOBS,
  ORDER_REFUND_JOB_WORST_CASE_MS,
  ORDER_REFUND_TICK_BUDGET_MS,
  type AuthenticatedUser,
  type Ctx,
  type PaymentWebhookEvent,
  type SimulatePurchaseResult,
  type StagingSweepOutcome
} from '#core/server/index.js';

import { ctxOf } from './ctx-of.js';
import type { AppVars } from './app-vars.js';
import type { AppDeps, MarketingAppDeps } from './composition.js';
import { readJson } from './read-json.js';
import { impersonationDeps } from './impersonation-guard.js';
import { checkoutConsentEvidence } from './auth-network.js';
import { clearCheckoutTestMarker, isRequestHostOrigin, requestHost } from './checkout-test-purchase-routes.js';
import { dispatchKsefInBackground } from './ksef-dispatch.js';
import { registerAuthenticatedMarketingRoutes } from './marketing-routes.js';
import { registerReportRoutes } from './report-routes.js';
import { registerM2mImportRoutes } from './import-routes.js';
import { shopCatalogRoutes } from './shop-catalog-routes.js';
import { shopOrderRoutes } from './shop-order-routes.js';
import { productDownloadMetadata } from './product-download-metadata.js';
import { shopAssetsRoutes } from './shop-assets-routes.js';
import { shopDownloadRoutes } from './shop-download-routes.js';
import { shopIntegrationRoutes } from './shop-integration-routes.js';
import { shopSettingsRoutes } from './shop-settings-routes.js';
import { shopProposalRoutes } from './shop-proposal-routes.js';
import { shopCouponRoutes } from './shop-coupon-routes.js';
import { shopCourseRoutes } from './shop-course-routes.js';
import { registerChangeProposalRoutes } from './change-proposal-routes.js';
import { registerConsentOAuth2Routes } from './oauth2-routes.js';
import { registerSignInClientRoutes } from './sign-in-client-routes.js';
import { registerPlatformSignInClientRoutes } from './platform-sign-in-client-routes.js';
import { registerEntitlementCheckRoute, registerApplicationKeyRoutes } from './entitlement-routes.js';
import { purchaseSmokeRoutes } from './purchase-smoke-routes.js';
import { registerShopMachineRoutes } from './shop-machine-auth.js';
import {
  createNotificationEventStream,
  parseLastEventId,
  replayRealtimeEvents,
  SSE_HEADERS,
  SSE_LIFETIME_MS,
} from './notifications-sse.js';
import { plainInternalError, respond, retryAfterHeaders } from './respond.js';
import { secretEquals } from './secret-equals.js';
import {
  assertSelfAuthenticatingRouteManifest,
  SELF_AUTHENTICATING_ROUTE_MANIFEST,
} from './self-authenticating-route-manifest.js';

const sanitizeStagingQuerySchema = z.object({ 'copied-sign-in-state': z.literal('remove').optional() }).strict();

const impersonationOf = (
  principal: ImpersonationPrincipal | undefined,
): ImpersonationView | null =>
  principal === undefined
    ? null
    : {
      id: principal.id,
      subjectMemberId: principal.subjectMemberId,
      subjectName: principal.subjectName,
      actorName: principal.actorName,
      expiresAt: principal.expiresAt,
    };

const probeCorsOrigins = async (req: HonoRequest, deps: AppDeps): Promise<string[]> => {
  const resolved = await resolveTenant(req.header('host') ?? '', req.header(TENANT_HEADER) ?? null, deps);
  if (!resolved.ok || resolved.value === null) return [new URL(deps.appBaseUrl).origin];
  const domains = await deps.tenantDomains.listByTenant(resolved.value.tenant.id);
  return [...new Set([
    new URL(tenantUrl(resolved.value.tenant.slug, '/', deps)).origin,
    new URL(deps.appBaseUrl).origin,
    ...domains
      .filter((domain) => domain.kind === 'custom' && domain.verified)
      .map((domain) => customDomainOrigin(domain.domain, deps)),
  ])];
};

const emailBranding = async (
  deps: AppDeps,
  tenantId: string,
  baseUrl: string,
): Promise<EmailBranding | undefined> => {
  const settings = await deps.tenants.findSettings(tenantId);
  return settings === null ? undefined : emailBrandingFrom(settings, baseUrl);
};

const issueMagicLink = async (
  deps: AppDeps,
  input: { email: string; tenantId: string; tenantName: string; language: string; baseUrl: string; },
) => {
  const branding = await emailBranding(deps, input.tenantId, input.baseUrl);
  await deps.authPort.requestMagicLink({
    email: input.email,
    callbackURL: input.baseUrl,
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    language: input.language,
    baseUrl: input.baseUrl,
    ...(branding === undefined ? {} : { branding }),
  });
  return deps.devMagicLinks.findByEmail(input.email);
};

const toProgressView = (progress: MemberCourseProgress): ProgressView => ({
  courseId: progress.courseId,
  completedLessonIds: progress.completedLessonIds,
  lastViewedLessonId: progress.lastViewedLessonId,
  lastViewedModuleId: progress.lastViewedModuleId,
  lastViewedChapterId: progress.lastViewedChapterId,
});

const lessonAttachmentMetadata = (attachment: LessonAttachment): LessonAttachmentMetadata => ({
  id: attachment.id,
  lessonId: attachment.lessonId,
  fileName: attachment.fileName,
  contentType: attachment.contentType,
  sizeBytes: attachment.sizeBytes,
  status: attachment.status,
  createdAt: attachment.createdAt,
});

const lessonAttachmentView = (attachment: LessonAttachment): LessonAttachmentView => ({
  ...lessonAttachmentMetadata(attachment),
  downloadPath: API_PATHS.studentLessonAttachmentDownload
    .replace(':lessonId', encodeURIComponent(attachment.lessonId))
    .replace(':attachmentId', encodeURIComponent(attachment.id)),
});

const productDownloadView = (
  asset: ProductDownloadAsset & { previousVersions?: ProductDownloadAsset[] },
  personalisationMaxBytes: number,
): ProductDownloadAssetView => ({
  previousVersions: (asset.previousVersions ?? []).map((previous) => productDownloadView(previous, personalisationMaxBytes)),
  ...productDownloadMetadata(asset, personalisationMaxBytes),
  downloadPath: API_PATHS.memberProductDownload
    .replace(':productId', encodeURIComponent(asset.productId))
    .replace(':assetId', encodeURIComponent(asset.id)),
});

const respondImageAssetUpload = async (
  begin: typeof beginCourseCoverUpload,
  ctx: Ctx,
  body: unknown,
  deps: AppDeps,
): Promise<Response> => {
  const parsed = imageAssetUploadRequestSchema.safeParse(body);
  if (!parsed.success) return respond(err(validation('Invalid image asset payload', parsed.error.flatten())));
  const result = await begin(ctx, parsed.data, deps);
  return respond(result.ok
    ? ok({
        key: result.value.key,
        servePath: result.value.servePath,
        upload: {
          url: result.value.uploadUrl,
          headers: { 'content-type': parsed.data.contentType },
          expiresAt: result.value.expiresAt,
        },
      })
    : result);
};

const respondImageAssetCompletion = async (
  complete: (ctx: Ctx, input: { key: string }, deps: AppDeps) => ReturnType<typeof completeCourseCoverUpload>,
  ctx: Ctx,
  body: unknown,
  deps: AppDeps,
): Promise<Response> => {
  const parsed = imageAssetCompleteRequestSchema.safeParse(body);
  if (!parsed.success) return respond(err(validation('Invalid image asset completion', parsed.error.flatten())));
  return respond(await complete(ctx, parsed.data, deps));
};

const tenantlessIdentity = (user: AuthenticatedUser): Identity => ({
  userId: user.userId,
  email: user.email,
  name: user.name,
  emailVerified: user.emailVerified,
  image: null,
  tenantAccess: 'none',
  tenantId: null,
  tenantSlug: null,
  tenantName: null,
  staffRole: null,
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

const checkoutIdentity = (tenant: { id: string; slug: string; name: string; }): Identity => ({
  userId: 'checkout',
  email: 'checkout@invalid.test',
  name: 'Checkout',
  emailVerified: false,
  image: null,
  tenantAccess: 'none',
  tenantId: tenant.id,
  tenantSlug: tenant.slug,
  tenantName: tenant.name,
  staffRole: null,
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
});

const apiKeyWindowStart = (now: string, durationMs: number): string =>
  new Date(Math.floor(Date.parse(now) / durationMs) * durationMs).toISOString();

const claimSubscriptionApiKeyRateLimit = async (
  tenantId: string,
  apiKeyId: string,
  deps: Pick<AppDeps, 'apiKeyRateLimits' | 'clock'>,
): Promise<Result<void, AppError>> => {
  const now = deps.clock.nowIso();
  const durationMs = 60_000;
  const windowStartedAt = apiKeyWindowStart(now, durationMs);
  const claimed = await deps.apiKeyRateLimits.claim(tenantId, {
    apiKeyId,
    period: 'minute',
    windowStartedAt,
    limit: 60,
  });
  if (claimed) return ok(undefined);
  return err(appError('rate_limited', 'Subscription API rate limit exceeded', {
    period: 'minute',
    retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(windowStartedAt) + durationMs - Date.parse(now)) / 1000)),
  }));
};

const recordCheckoutConsents = async (
  deps: AppDeps,
  input: {
    tenant: { id: string; slug: string; name: string; };
    email: string | undefined;
    selectedDefinitionIds: string[];
    attachedDefinitionIds: string[];
    productId: string;
    orderId: string;
    collectedAt: string;
    confirmationBaseUrl: string;
    ip?: string;
    userAgent?: string;
  },
): Promise<void> => {
  if (deps.marketing === undefined || input.email === undefined || input.selectedDefinitionIds.length === 0) return;
  const proofRef = `product:${input.productId};order:${input.orderId}`;
  try {
    const recorded = await recordCheckoutMarketingConsents(
      { identity: checkoutIdentity(input.tenant) },
      {
        email: input.email,
        selectedDefinitionIds: input.selectedDefinitionIds,
        attachedDefinitionIds: input.attachedDefinitionIds,
        evidence: {
          collectedAt: input.collectedAt,
          proofRef,
          ...(input.ip === undefined ? {} : { ip: input.ip }),
          ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
        },
        confirmationBaseUrl: input.confirmationBaseUrl,
      },
      {
        definitions: deps.marketing.definitions,
        consents: deps.marketing.marketingConsents,
        confirmations: deps.marketing.confirmations,
        members: deps.members,
        tenants: deps.tenants,
        outbox: deps.emailOutbox,
        ids: deps.ids,
        tokens: { nextToken: () => crypto.randomUUID().replaceAll('-', '') },
        clock: deps.clock,
      },
    );
    if (!recorded.ok) {
      deps.logger.error(`[checkout-consent] tenant=${input.tenant.id} proof=${proofRef} error=${recorded.error.code}:${recorded.error.message}`);
    }
  } catch (cause) {
    deps.logger.error(`[checkout-consent] tenant=${input.tenant.id} proof=${proofRef} unexpected=${String(cause)}`);
  }
};

type AuthSendLogLatestDeps = Pick<AppDeps, 'operatorSecret'> & {
  tenants: Pick<AppDeps['tenants'], 'findBySlug'>;
  marketing?: {
    emailSends: Pick<NonNullable<AppDeps['marketing']>['emailSends'], 'listByEmailAcrossKinds'>;
  } | undefined;
};

const AUTH_SEND_LOG_SOURCE_KIND = { 'magic-link': 'auth-magic-link' } as const;

export const registerAuthSendLogLatestRoute = (
  app: Hono<AppVars>,
  deps: AuthSendLogLatestDeps,
): void => {
  app.get(API_PATHS.authSendLogLatest, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.operatorSecret)) {
      return respond(err(unauthorized('Invalid operator secret')));
    }
    const parsed = authSendLogLatestQuerySchema.safeParse({
      tenant: c.req.query('tenant'),
      kind: c.req.query('kind'),
      since: c.req.query('since'),
    });
    if (!parsed.success) {
      return respond(err(validation('Invalid auth send-log query', parsed.error.flatten())));
    }
    const tenant = await deps.tenants.findBySlug(parsed.data.tenant);
    if (tenant === null) return respond(err(tenantNotFound()));
    if (deps.marketing === undefined) {
      return respond(err(internal('E-mail send observability is not configured')));
    }
    const sourceKind = AUTH_SEND_LOG_SOURCE_KIND[parsed.data.kind];
    const since = Date.parse(parsed.data.since);
    const send = (await deps.marketing.emailSends.listByEmailAcrossKinds(
      tenant.id,
      SMOKE_TENANT_MEMBER_EMAIL,
    )).find((candidate) =>
      candidate.kind === 'transactional'
      && candidate.sourceKind === sourceKind
      && candidate.transport === 'platform'
      && Date.parse(candidate.createdAt) >= since
      && (candidate.status === 'queued' || candidate.status === 'sent' || candidate.status === 'failed'));
    if (send === undefined) return respond(ok(null));
    return respond(ok(authSendLogLatestOutputSchema.parse({
      status: send.status,
      kind: parsed.data.kind,
      queuedAt: send.createdAt,
      settledAt: send.status === 'sent' ? send.sentAt : null,
    })));
  });
};

const sweepExpiredStockReservations = async (deps: Pick<AppDeps, 'releaseExpiredStockReservations' | 'logger'>): Promise<void> => {
  try {
    await deps.releaseExpiredStockReservations();
  } catch (error) {
    deps.logger.error(`[stock] expired reservation sweep failed: ${safeErrorMessage(error)}`);
  }
};

const CRON_FUNCTION_LIMIT_MS = 60_000;

// A sweep starts a row only when what is left covers its lock wait and each delete, endpoint lookup included, so the
// sweeps' lock waits and storage requests end by the tick end; the margin is for their database statements and the answer.
const STAGING_SWEEP_MARGIN_MS = 10_000;

const STAGING_SWEEP_TICK_END_MS = CRON_FUNCTION_LIMIT_MS - STAGING_SWEEP_MARGIN_MS;

const runStagingSweep = async (
  failure: string,
  sweep: () => Promise<Result<StagingSweepOutcome, AppError>>,
  logger: AppDeps['logger'],
): Promise<void> => {
  try {
    const swept = await sweep();
    if (!swept.ok) logger.error(`${failure}: ${swept.error.message}`);
    else if (swept.value.failed > 0) logger.error(`${failure}: ${String(swept.value.failed)} of its steps failed`);
  } catch (error) {
    logger.error(`${failure}: ${safeErrorMessage(error)}`);
  }
};

/** Runs after e-mail and refund dispatch, and the two sweeps side by side, so a sweep that uses its budget delays neither. */
const sweepStagedObjects = async (
  deps: Pick<AppDeps, 'sweepQuarantinedImages' | 'sweepKeyDownloadFiles' | 'logger' | 'clock'>,
  tickStartedAt: number,
): Promise<void> => {
  const tick = { deadlineAt: tickStartedAt + STAGING_SWEEP_TICK_END_MS };
  if (Date.parse(deps.clock.nowIso()) >= tick.deadlineAt) return;
  await Promise.all([
    runStagingSweep('[change-proposal] quarantined image sweep failed', () => deps.sweepQuarantinedImages(tick), deps.logger),
    runStagingSweep('[key-download] staged download file sweep failed', () => deps.sweepKeyDownloadFiles(tick), deps.logger),
  ]);
};

const dispatchDueFreeCheckoutFulfilments = async (
  deps: Pick<AppDeps, 'dispatchFreeCheckoutFulfilments' | 'logger'>,
  tickStartedAt: number,
  limits: { maxJobs?: number } = {},
): Promise<void> => {
  try {
    const result = await deps.dispatchFreeCheckoutFulfilments({ deadlineAt: tickStartedAt + FREE_CHECKOUT_TICK_BUDGET_MS, ...limits });
    if (!result.ok) deps.logger.error(`[free-checkout] tick dispatch failed: ${result.error.message}`);
  } catch (error) {
    deps.logger.error(`[free-checkout] tick dispatch failed: ${safeErrorMessage(error)}`);
  }
};

const dispatchDueOrderRefunds = async (
  deps: Pick<AppDeps, 'dispatchOrderRefundJobs' | 'logger'>,
  tickStartedAt: number,
  limits: { maxJobs?: number; jobBudgetMs?: number } = {},
): Promise<void> => {
  try {
    const result = await deps.dispatchOrderRefundJobs({ deadlineAt: tickStartedAt + ORDER_REFUND_TICK_BUDGET_MS, ...limits });
    if (!result.ok) deps.logger.error(`[order-refund] tick dispatch failed: ${result.error.message}`);
  } catch (error) {
    deps.logger.error(`[order-refund] tick dispatch failed: ${safeErrorMessage(error)}`);
  }
};

type MarketingUncertainRouteDeps = Pick<AppDeps, 'clock'> & {
  marketing?: Pick<MarketingAppDeps, 'campaigns' | 'marketingOutbox' | 'sesSettings' | 'uncertainPolicy'> & {
    scheduler: Pick<MarketingAppDeps['scheduler'], 'scheduleCampaignTick'>;
  };
};

export const registerMarketingUncertainRoutes = (app: Hono<AppVars>, deps: MarketingUncertainRouteDeps): void => {
  const uncertainDeps = () => {
    if (deps.marketing === undefined) return null;
    return {
      campaigns: deps.marketing.campaigns,
      marketingOutbox: deps.marketing.marketingOutbox,
      sesSettings: deps.marketing.sesSettings,
      clock: deps.clock,
      policy: deps.marketing.uncertainPolicy,
      scheduler: deps.marketing.scheduler,
    };
  };
  app.get(API_PATHS.marketingCampaignUncertain, async (c) => {
    const marketing = uncertainDeps();
    if (marketing === null) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getCampaignUncertain(ctxOf(c), { campaignId: c.req.param('id') }, marketing));
  });
  app.post(API_ROUTES.marketingCampaignUncertainResolve.path, async (c) => {
    const marketing = uncertainDeps();
    if (marketing === null) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = marketingCampaignUncertainMarkNotSentInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid uncertain resolution payload', parsed.error.flatten())));
    if (parsed.data.campaignId !== c.req.param('id')) return respond(err(validation('Campaign id does not match the path')));
    return respond(await markCampaignUncertainNotSent(ctxOf(c), parsed.data, marketing));
  });
  app.post(API_ROUTES.marketingCampaignUncertainRetry.path, async (c) => {
    const marketing = uncertainDeps();
    if (marketing === null) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = marketingCampaignUncertainRetryInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid uncertain retry payload', parsed.error.flatten())));
    if (parsed.data.campaignId !== c.req.param('id')) return respond(err(validation('Campaign id does not match the path')));
    return respond(await retryCampaignUncertain(ctxOf(c), parsed.data, marketing));
  });
};

export const registerInternalRoutes = (app: Hono<AppVars>, deps: AppDeps): void => {
  const selfAuthenticatingRouteStart = app.routes.length;
  registerConsentOAuth2Routes(app, deps);
  registerOperatorTenantRoutes(app, deps);
  registerOperatorErasureRoutes(app, deps);
  registerOperatorOrganizationRoutes(app, deps);
  const sesWebhookBaseUrl = createSesWebhookBaseUrlResolver({
    tenants: deps.tenants,
    routing: deps,
  });
  app.post(API_PATHS.emailDispatch, async (c) => {
    const tickStartedAt = Date.parse(deps.clock.nowIso());
    if (!secretEquals(c.req.header(EMAIL_DISPATCH_SECRET_HEADER), deps.emailDispatchSecret)) {
      return respond(err(unauthorized('Invalid email dispatch secret')));
    }
    await deps.drainNotificationFanout();
    await sweepExpiredStockReservations(deps);
    const emails = await deps.dispatchEmails('manual');
    await dispatchDueFreeCheckoutFulfilments(deps, tickStartedAt);
    await dispatchDueOrderRefunds(deps, tickStartedAt);
    await sweepStagedObjects(deps, tickStartedAt);
    return respond(emails);
  });

  app.get(API_PATHS.emailDispatch, async (c) => {
    const tickStartedAt = Date.parse(deps.clock.nowIso());
    if (!secretEquals(c.req.header('authorization'), `Bearer ${deps.emailDispatchCronSecret}`)) {
      return respond(err(unauthorized('Invalid email dispatch secret')));
    }
    await deps.drainNotificationFanout();
    await sweepExpiredStockReservations(deps);
    const emails = await deps.dispatchEmails('cron');
    await dispatchDueFreeCheckoutFulfilments(deps, tickStartedAt, { maxJobs: FREE_CHECKOUT_CRON_TICK_MAX_JOBS });
    await dispatchDueOrderRefunds(deps, tickStartedAt, { maxJobs: ORDER_REFUND_CRON_TICK_MAX_JOBS, jobBudgetMs: ORDER_REFUND_JOB_WORST_CASE_MS });
    await runMetaCapiDispatch(deps.metaCapi, deps.logger, 'cron');
    await sweepStagedObjects(deps, tickStartedAt);
    if (deps.furgonetkaWebhook !== undefined && Date.parse(deps.clock.nowIso()) - tickStartedAt < 30_000) {
      try {
        const failures = await dispatchFurgonetkaTracking(deps.furgonetkaWebhook);
        if (failures > 0) deps.logger.warn('Furgonetka tracking jobs could not be completed');
      } catch {
        deps.logger.warn('Furgonetka tracking dispatch could not be completed');
      }
    }
    if (deps.shipxIntegration !== undefined && deps.orderDetails !== undefined && Date.parse(deps.clock.nowIso()) - tickStartedAt < 30_000) {
      try {
        const failures = await dispatchQueuedShipxTracking({ ...deps.shipxIntegration, orderDetails: deps.orderDetails, clock: deps.clock });
        if (failures > 0) deps.logger.warn('InPost ShipX tracking jobs could not be completed');
      } catch {
        deps.logger.warn('InPost ShipX tracking dispatch could not be completed');
      }
    }
    return respond(emails);
  });

  app.post(API_PATHS.autoInvoiceDispatch, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.autoInvoiceDispatchSecret)) {
      return respond(err(unauthorized('Invalid automatic invoice dispatch secret')));
    }
    return respond(await deps.dispatchAutoInvoices());
  });

  app.get(API_PATHS.autoInvoiceDispatch, async (c) => {
    if (!secretEquals(c.req.header('authorization'), `Bearer ${deps.autoInvoiceDispatchSecret}`)) {
      return respond(err(unauthorized('Invalid automatic invoice dispatch secret')));
    }
    return respond(await deps.dispatchAutoInvoices());
  });

  app.post(API_PATHS.tenantDomainDispatch, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.domainCheckSecret)) {
      return respond(err(unauthorized('Invalid domain check secret')));
    }
    return respond(await deps.checkTenantDomains());
  });

  app.post(API_PATHS.smokeTenantReseed, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.operatorSecret)) {
      return respond(err(unauthorized('Invalid operator secret')));
    }
    if (deps.smokeTenantReseed === undefined) {
      return respond(err(internal('The smoke tenant reseed is not configured')));
    }
    return respond(await reseedSmokeTenant(deps.smokeTenantReseed));
  });

  app.post(API_PATHS.sanitizeStagingSecrets, async (c) => {
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.operatorSecret)) {
      return respond(err(unauthorized('Invalid operator secret')));
    }
    const mode = sanitizeStagingQuerySchema.safeParse(c.req.query());
    if (!mode.success) return respond(err(validation('Invalid staging sanitation query', mode.error.flatten())));
    return respond(await sanitizeStagingSecrets(deps.sanitizeStagingSecrets, {
      removeCopiedSignInState: mode.data['copied-sign-in-state'] === 'remove',
    }));
  });
  registerAuthSendLogLatestRoute(app, deps);
  registerSecretFingerprintsRoute(app, deps);

  app.get(API_PATHS.tenantDomainDispatch, async (c) => {
    if (!secretEquals(c.req.header('authorization'), `Bearer ${deps.domainCheckSecret}`)) {
      return respond(err(unauthorized('Invalid domain check secret')));
    }
    return respond(await deps.checkTenantDomains());
  });

  const purgeRateLimitWindows = async (): Promise<void> => {
    const purged = await purgeExpiredRateLimitWindows({
      buckets: deps.rateLimitBuckets,
      clock: deps.clock,
    });
    if (!purged.ok) {
      deps.logger.error(`[rate-limit-purge] ${purged.error.code}:${purged.error.message}`);
    }
    const purgedEmailChanges = await purgeExpiredEmailChangeRequests({
      requests: deps.accountEmailChange.requests,
      clock: deps.clock,
    });
    if (!purgedEmailChanges.ok) {
      deps.logger.error(`[email-change-purge] ${purgedEmailChanges.error.code}:${purgedEmailChanges.error.message}`);
    }
    const purgedTestTokens = await purgeExpiredCheckoutTestTokens(deps);
    if (!purgedTestTokens.ok) {
      deps.logger.error(`[checkout-test-token-purge] ${purgedTestTokens.error.code}`);
    }
  };

  app.post(API_PATHS.ksefDispatch, async (c) => {
    if (deps.ksef === undefined) return respond(err(internal('KSeF is not configured')));
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.ksef.dispatchSecret)) {
      return respond(err(unauthorized('Invalid KSeF dispatch secret')));
    }
    await purgeRateLimitWindows();
    return respond(await deps.ksef.dispatch());
  });

  app.get(API_PATHS.ksefDispatch, async (c) => {
    if (deps.ksef === undefined) return respond(err(internal('KSeF is not configured')));
    if (!secretEquals(c.req.header('authorization'), `Bearer ${deps.ksef.dispatchSecret}`)) {
      return respond(err(unauthorized('Invalid KSeF dispatch secret')));
    }
    await purgeRateLimitWindows();
    return respond(await deps.ksef.dispatch());
  });

  app.get(API_PATHS.globalSchedulerRuns, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.marketing.cronSecret)) {
      return respond(err(unauthorized('Invalid scheduler operator secret')));
    }
    const parsed = schedulerRunsQuerySchema.safeParse({
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('campaignId') === undefined ? {} : { campaignId: c.req.query('campaignId') }),
      ...(c.req.query('includeIdle') === undefined ? {} : { includeIdle: c.req.query('includeIdle') }),
      ...(c.req.query('since') === undefined ? {} : { since: c.req.query('since') }),
      ...(c.req.query('cursor') === undefined ? {} : { cursor: c.req.query('cursor') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    });
    return parsed.success
      ? respond(await listGlobalSchedulerRuns(parsed.data, { runs: deps.marketing.runs }))
      : respond(err(validation('Invalid scheduler runs query', parsed.error.flatten())));
  });

  app.get(API_PATHS.globalSchedulerRun, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    if (!secretEquals(c.req.header(SCHEDULER_OPERATOR_SECRET_HEADER), deps.marketing.cronSecret)) {
      return respond(err(unauthorized('Invalid scheduler operator secret')));
    }
    return respond(await getGlobalSchedulerRun({ runId: c.req.param('id') }, { runs: deps.marketing.runs }));
  });

  app.post(API_PATHS.termsConsent, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    if (!user) return respond(err(unauthorized()));
    const body: unknown = await readJson(c.req.raw);
    const parsed = termsConsentRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid consent payload', parsed.error.flatten())));
    }
    return respond(
      await enforceTermsConsent(
        tenant.value.tenant.id,
        { accepted: parsed.data.accepted, userId: user.userId, email: user.email, source: 'register' },
        deps,
      ),
    );
  });

  app.post(API_PATHS.tenants, async (c) => {
    const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    if (!user) return respond(err(unauthorized()));
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantCreateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid tenant payload', parsed.error.flatten())));
    }
    const result = await createTenant({ identity: tenantlessIdentity(user) }, parsed.data, deps);
    return respond(result.ok ? ok({ tenant: result.value }) : result);
  });

  if (deps.devEndpoints.simulatedPayments) {
    app.post(API_PATHS.devSimulatePurchase, async (c) => {
      const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
      if (!tenant.ok) return respond(tenant);
      if (!tenant.value) return respond(err(tenantNotFound()));

      const body: unknown = await readJson(c.req.raw);
      const parsed = simulatePurchaseInputSchema.safeParse(body);
      if (!parsed.success) return respond(err(validation('Invalid purchase payload', parsed.error.flatten())));
      const invoiceRequest = resolveCheckoutInvoiceRequest(parsed.data);
      if (!invoiceRequest.ok) return respond(invoiceRequest);
      const invoiceRequested = invoiceRequest.value;

      const selection = await validateCheckoutSelection(tenant.value.tenant.id, parsed.data, deps, { shipping: 'resolve', mode: 'test', coupons: 'apply' });
      if (!selection.ok) return respond(selection);
      const selectedProducts = selection.value.products ?? [selection.value.product];
      const attachedDefinitionIds = [...new Set(selectedProducts.flatMap((product) => product.checkoutConsentDefinitionIds ?? []))];

      const consent = await validateTermsConsent(
        tenant.value.tenant.id,
        parsed.data.termsAccepted,
        deps.tenants,
      );
      if (!consent.ok) return respond(consent);

      const language = parsed.data.language
        ?? (await deps.tenants.findSettings(tenant.value.tenant.id))?.defaultLanguage
        ?? DEFAULT_LANGUAGE;
      let result: Result<SimulatePurchaseResult, AppError>;
      if (parsed.data.couponCode === undefined) {
        result = await simulateValidatedPurchase(
          tenant.value.tenant.id,
          {
            email: parsed.data.email,
            productId: parsed.data.productId,
            ...(parsed.data.billing === undefined ? {} : { billing: parsed.data.billing }),
            ...(invoiceRequested === null ? {} : { invoiceRequested }),
          },
          selection.value,
          deps,
        );
      } else if (
        deps.coupons === undefined ||
        deps.couponRedemptions === undefined ||
        deps.couponCheckoutSessions === undefined ||
        deps.priceHistory === undefined
      ) {
        result = err(internal('Coupon checkout is not configured'));
      } else {
        const priced = await priceShippedCheckout(tenant.value.tenant.id, parsed.data, selection.value, deps);
        if (!priced.ok) return respond(priced);
        const { selection: checkout } = priced.value;
        const { price, product, productPrices, salesLinkId } = checkout;
        const products = checkout.products ?? [product];
        const validated = priced.value.coupon ?? await validateCouponForCheckout(
          tenant.value.tenant.id,
          {
            code: parsed.data.couponCode,
            email: parsed.data.email,
            productId: product.id,
            ...(productPrices === undefined ? {} : { productIds: products.map((item) => item.id), products: productPrices.map((selectedPrice) => ({ productId: selectedPrice.productId, priceId: selectedPrice.id, amountCents: selectedPrice.amountCents })) }),
            priceId: price?.id ?? null,
            priceKind: price?.kind ?? 'one_time',
            amountCents: productPrices?.reduce((total, selectedPrice) => total + selectedPrice.amountCents, 0) ?? price?.amountCents ?? product.priceCents,
            currency: productPrices?.[0]?.currency ?? price?.currency ?? product.currency,
          },
          {
            coupons: deps.coupons,
            redemptions: deps.couponRedemptions,
            priceHistory: deps.priceHistory,
            clock: deps.clock,
          },
        );
        if (!validated.ok) {
          result = validated;
        } else {
          const shippingAvailability = await checkSelectedShippingCoupon(tenant.value.tenant.id, checkout, deps, validated.value.coupon.id);
          if (!shippingAvailability.ok) return respond(shippingAvailability);
          const captured = await captureCheckoutSelection(tenant.value.tenant.id, checkout, deps, undefined, undefined, validated.value.lineDiscounts);
          if (!captured.ok) return respond(captured);
          const hold = await reserveCheckoutStock(tenant.value.tenant.id, { checkoutSnapshotId: captured.value.checkoutSnapshotId, products, lines: captured.value.lines }, deps);
          if (!hold.ok) return respond(hold);
          try {
            const finalShipping = await checkCheckoutHandoff(tenant.value.tenant.id, checkout, parsed.data, validated.value.coupon.id, deps);
            if (!finalShipping.ok) {
              const tenantId = tenant.value.tenant.id;
              await cleanUpFailedCheckout([() => releaseCheckoutStock(tenantId, hold.value, 'checkout_failed', deps)], deps.logger);
              return respond(finalShipping);
            }
            const couponSessionId = deps.ids.nextId();
            const objectId = `simulated_${couponSessionId}`;
            const captureId = deps.ids.nextId();
            await deps.checkoutConsentCaptures.create(tenant.value.tenant.id, {
              id: captureId,
              capture: buildCheckoutConsentCapture(parsed.data, {
                attachedDefinitionIds,
                collectedAt: deps.clock.nowIso(),
                confirmationBaseUrl: await marketingConfirmationBaseUrl(tenant.value.tenant, deps.surfaceOrigins),
                ...checkoutConsentEvidence(c, deps.authTrustedProxyHeader),
              }),
              createdAt: deps.clock.nowIso(),
            });
            await deps.couponCheckoutSessions.create(tenant.value.tenant.id, {
              id: couponSessionId,
              tenantId: tenant.value.tenant.id,
              couponId: validated.value.coupon.id,
              providerSessionId: objectId,
              memberEmail: parsed.data.email,
              productId: product.id,
              priceId: price?.id ?? null,
              originalCents: validated.value.breakdown.originalCents,
              discountCents: validated.value.breakdown.discountCents,
              finalCents: validated.value.breakdown.finalCents,
              currency: validated.value.breakdown.currency,
              startedAt: deps.clock.nowIso(),
            });
            const event: PaymentWebhookEvent = {
              id: `event_${objectId}`,
              type: 'checkout.session.completed',
              objectId,
              checkoutSession: {
                email: parsed.data.email,
                subscriptionId: price?.kind === 'recurring' ? `subscription_${couponSessionId}` : null,
                paymentIntentId: null,
                invoiceId: null,
                amountTotalCents: validated.value.breakdown.finalCents + (captured.value.shippingCents ?? 0),
                discountTotalCents: validated.value.breakdown.discountCents,
                ...(captured.value.shippingCents === undefined ? {} : {
                  shipping: simulatedShippingDetails(checkout.shipping?.allowedCountries ?? ['PL']),
                  shippingCostCents: captured.value.shippingCents,
                }),
                metadata: {
                  tenantId: tenant.value.tenant.id,
                  productId: product.id,
                  priceId: price?.id ?? null,
                  memberEmail: parsed.data.email,
                  language,
                  couponCheckoutSessionId: couponSessionId,
                  checkoutConsentCaptureId: captureId,
                  ...(salesLinkId === undefined ? {} : { salesLinkId, productIds: products.map((item) => item.id).join(',') }),
                  ...(captured.value.checkoutSnapshotId === undefined ? {} : { checkoutSnapshotId: captured.value.checkoutSnapshotId }),
                },
              },
            };
            const fulfilled = await fulfillStripeWebhook(
              tenant.value.tenant,
              event,
              { ...deps, exposeMagicLinks: deps.devEndpoints.exposeMagicLinks },
              'simulated',
            );
            if (!fulfilled.ok) {
              const tenantId = tenant.value.tenant.id;
              await cleanUpFailedCheckout([() => releaseCheckoutStock(tenantId, hold.value, 'checkout_failed', deps)], deps.logger);
              result = fulfilled;
            } else {
              const order = await deps.paymentRefunds.findOrderByProviderObjectIds(
                tenant.value.tenant.id,
                { checkoutSession: objectId },
              );
              const subscription = order === null
                ? undefined
                : (await deps.subscriptions.listForMember(
                  tenant.value.tenant.id,
                  order.memberId,
                )).find((candidate) => candidate.productId === selection.value.product.id);
              result = order === null
                ? err(internal('Coupon fulfillment did not create an order'))
                : ok({
                  memberId: order.memberId,
                  productId: selection.value.product.id,
                  alreadyOwned: false,
                  subscriptionId: subscription?.id ?? null,
                  orderId: order.id,
                });
            }
          } catch (cause) {
            const tenantId = tenant.value.tenant.id;
            await cleanUpFailedCheckout([() => releaseCheckoutStock(tenantId, hold.value, 'checkout_failed', deps)], deps.logger);
            throw cause;
          }
        }
      }
      if (!result.ok) return respond(result);

      if (parsed.data.couponCode === undefined) {
        const terms = await enforceTermsConsent(
          tenant.value.tenant.id,
          {
            accepted: parsed.data.termsAccepted,
            userId: null,
            email: parsed.data.email,
            source: 'checkout',
          },
          deps,
        );
        if (!terms.ok) return respond(terms);

        if (result.value.orderId !== null) {
          await recordCheckoutConsents(deps, {
            tenant: tenant.value.tenant,
            email: parsed.data.email,
            selectedDefinitionIds: parsed.data.marketingConsentDefinitionIds,
            attachedDefinitionIds,
            productId: selection.value.product.id,
            orderId: result.value.orderId,
            collectedAt: deps.clock.nowIso(),
            confirmationBaseUrl: await marketingConfirmationBaseUrl(tenant.value.tenant, deps.surfaceOrigins),
            ...checkoutConsentEvidence(c, deps.authTrustedProxyHeader),
          });
        }
      }

      if (result.value.orderId !== null) {
        const orderDetails = deps.orderDetails;
        const paidOrder = orderDetails === undefined
          ? null
          : await orderDetails.findById(tenant.value.tenant.id, result.value.orderId);
        if (paidOrder !== null && orderDetails !== undefined) {
          await autoIssueOnPayment(tenant.value.tenant.id, paidOrder, {
            invoices: deps.invoices,
            invoicing: deps.invoicing,
            orderDetails,
            tenants: deps.tenants,
            tenantSecrets: deps.tenantSecrets,
            secretCrypto: deps.secretCrypto,
            configSources: deps.configSources,
            ids: deps.ids,
            clock: deps.clock,
          });
        }
      }

      const baseUrl = await resolveSurfaceOrigin(tenant.value.tenant, 'member', deps.surfaceOrigins);
      const issuedMagicLink = await issueMagicLink(deps, {
        email: parsed.data.email,
        tenantId: tenant.value.tenant.id,
        tenantName: tenant.value.tenant.name,
        language,
        baseUrl,
      });
      const magicLink = deps.devEndpoints.exposeMagicLinks ? issuedMagicLink : null;
      return respond(ok({ ...result.value, magicLink }));
    });

    app.get(API_PATHS.devMagicLink, async (c) => {
      const email = c.req.query('email');
      if (!email) return respond(err(validation('Missing "email" query parameter')));
      return respond(ok({ magicLink: await deps.devMagicLinks.findByEmail(email) }));
    });

    app.get(API_PATHS.devEmail, async (c) => {
      const to = c.req.query('to');
      if (!to) return respond(err(validation('Missing "to" query parameter')));
      return respond(ok({ email: await deps.devEmails.findByRecipient(to) }));
    });

    app.post(API_PATHS.devGrant, async (c) => {
      const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
      if (!tenant.ok) return respond(tenant);
      if (!tenant.value) return respond(err(tenantNotFound()));

      const body: unknown = await readJson(c.req.raw);
      const parsed = devGrantInputSchema.safeParse(body);
      if (!parsed.success) return respond(err(validation('Invalid grant payload', parsed.error.flatten())));

      return respond(await devGrantProduct(tenant.value.tenant.id, parsed.data, deps));
    });

    const simulateSubscriptionRoute = (
      path: string,
      run: typeof simulateSubscriptionCycle,
    ): void => {
      app.post(path, async (c) => {
        const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
        if (!tenant.ok) return respond(tenant);
        if (!tenant.value) return respond(err(tenantNotFound()));

        const body: unknown = await readJson(c.req.raw);
        const parsed = subscriptionSimulateInputSchema.safeParse(body);
        if (!parsed.success) return respond(err(validation('Invalid subscription payload', parsed.error.flatten())));

        const result = await run(tenant.value.tenant, parsed.data.subscriptionId, {
          ...deps,
          exposeMagicLinks: deps.devEndpoints.exposeMagicLinks,
        });
        return respond(result);
      });
    };

    simulateSubscriptionRoute(API_PATHS.devSubscriptionSimulateCycle, simulateSubscriptionCycle);
    simulateSubscriptionRoute(API_PATHS.devSubscriptionSimulateFailure, simulateSubscriptionFailure);
  }

  app.post(API_PATHS.m2mEnroll, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));

    const presentedKey = c.req.header(API_KEY_HEADER);
    if (presentedKey === undefined) return respond(err(unauthorized('Missing API key')));
    const authed = await authenticateApiKey(tenant.value.tenant.id, presentedKey, deps);
    if (!authed.ok) return respond(authed);
    if (!apiKeyHasCapability(authed.value, 'enrollment:create')) {
      return respond(err(forbidden('enrollment:create is not permitted')));
    }

    const body: unknown = await readJson(c.req.raw);
    const parsed = m2mEnrollRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid enrollment payload', parsed.error.flatten())));

    const result = await m2mEnroll(tenant.value.tenant, parsed.data, {
      ...deps,
      exposeMagicLinks: deps.devEndpoints.exposeMagicLinks,
    });
    return respond(result);
  });


  app.post(API_PATHS.m2mAdoptStripeSubscription, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));
    const authed = await authenticateApiKey(tenant.value.tenant.id, c.req.header(API_KEY_HEADER) ?? '', deps);
    if (!authed.ok) return respond(authed);
    if (!apiKeyHasCapability(authed.value, 'subscriptions:adopt')) return respond(err(forbidden('subscriptions:adopt is not permitted')));
    const limited = await claimSubscriptionApiKeyRateLimit(tenant.value.tenant.id, authed.value.id, deps);
    if (!limited.ok) return respond(limited);
    const parsed = adoptStripeSubscriptionRequestSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid subscription request')));
    return respond(await m2mAdoptStripeSubscription(tenant.value.tenant.id, parsed.data, deps));
  });

  app.get(API_PATHS.m2mListStripeSubscriptions, async (c) => {
    const tenant = await resolveTenant(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
    if (!tenant.ok) return respond(tenant);
    if (!tenant.value) return respond(err(tenantNotFound()));
    const authed = await authenticateApiKey(tenant.value.tenant.id, c.req.header(API_KEY_HEADER) ?? '', deps);
    if (!authed.ok) return respond(authed);
    if (!apiKeyHasCapability(authed.value, 'subscriptions:read')) return respond(err(forbidden('subscriptions:read is not permitted')));
    const limited = await claimSubscriptionApiKeyRateLimit(tenant.value.tenant.id, authed.value.id, deps);
    if (!limited.ok) return respond(limited);
    const parsed = listStripeSubscriptionsInputSchema.safeParse({ ...c.req.query(), ...(c.req.query('unadopted') === undefined ? {} : { unadopted: c.req.query('unadopted') === 'true' ? true : c.req.query('unadopted') === 'false' ? false : c.req.query('unadopted') }) });
    if (!parsed.success) return respond(err(validation('Invalid subscription request')));
    return respond(await m2mListStripeSubscriptions(tenant.value.tenant.id, parsed.data, deps));
  });

  registerAuthenticatedMarketingRoutes(app, deps);
  registerM2mMarketingContactRoutes(app, deps);
  registerMarketingImportWorkerRoute(app, deps);
  registerM2mImportRoutes(app, deps);
  registerReportRoutes(app, deps);
  registerEntitlementCheckRoute(app, deps);
  registerShopMachineRoutes(app, deps, [...shopCatalogRoutes(deps), ...shopOrderRoutes(deps), ...shopSettingsRoutes(deps), ...shopAssetsRoutes(deps), ...shopDownloadRoutes(deps), ...shopIntegrationRoutes(deps), ...shopProposalRoutes(deps), ...shopCourseRoutes(deps), ...shopCouponRoutes(deps), ...purchaseSmokeRoutes(deps)]);

  assertSelfAuthenticatingRouteManifest(
    app.routes.slice(selfAuthenticatingRouteStart),
    SELF_AUTHENTICATING_ROUTE_MANIFEST,
  );

  app.use('/api/*', async (c, next) => {
    const cached = c.get('actorAuth');
    const user = cached?.user ?? await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
    const identity = cached === undefined
      ? await resolveIdentity(
        user,
        {
          host: c.req.header('host') ?? '',
          tenantHeader: c.req.header(TENANT_HEADER) ?? null,
        },
        deps,
      )
      : ok(cached.identity);
    if (!identity.ok) return respond(identity);
    c.set('identity', c.get('impersonationIdentity') ?? identity.value);
    if (user !== null) c.set('sessionId', user.sessionId);
    await next();
  });

  app.get(API_PATHS.marketingConsentDefinitions, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await listMarketingConsentDefinitions(ctxOf(c), { definitions: deps.marketing.definitions }));
  });

  app.get(API_PATHS.tenantSchedulerRuns, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = schedulerRunsQuerySchema.safeParse({
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('campaignId') === undefined ? {} : { campaignId: c.req.query('campaignId') }),
      ...(c.req.query('includeIdle') === undefined ? {} : { includeIdle: c.req.query('includeIdle') }),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('since') === undefined ? {} : { since: c.req.query('since') }),
      ...(c.req.query('cursor') === undefined ? {} : { cursor: c.req.query('cursor') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    });
    return parsed.success
      ? respond(await listSchedulerRunsForTenant(
        ctxOf(c),
        parsed.data,
        { runs: deps.marketing.runs, clock: deps.clock },
      ))
      : respond(err(validation('Invalid scheduler runs query', parsed.error.flatten())));
  });

  app.get(API_PATHS.tenantSchedulerRun, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getSchedulerRunForTenant(
      ctxOf(c),
      { runId: c.req.param('id') },
      { runs: deps.marketing.runs },
    ));
  });

  registerSessionMarketingContactRoutes(app, deps);
  registerSessionMarketingSignupRoutes(app, deps);
  registerSurveyRoutes(app, deps);
  registerListLayoutRoutes(app, deps);
  registerPushDeviceRoutes(app, deps);
  registerSalesLinkRoutes(app, deps);
  registerOrderVerificationRoutes(app, deps);
  registerMetaCapiRoutes(app, deps);
  registerOrderFulfilmentRoutes(app, deps);
  registerStaffRefundRoutes(app, deps);
  registerChangeProposalRoutes(app, deps);
  registerSignInClientRoutes(app, deps);
  registerPlatformSignInClientRoutes(app, deps);
  registerOrderChangeRoutes(app, deps);
  registerAccountEmailChangeRequestRoute(app, deps);
  registerBuyerTimelineRoutes(app, deps);
  registerShipxRoutes(app, deps);
  registerShipxWebhookSettings(app, deps.shipxWebhook);
  registerFurgonetkaOrderRoutes(app, deps.furgonetkaPurchase);
  registerFurgonetkaRoutes(app, deps.furgonetka);
  registerFurgonetkaWebhookSettings(app, deps.furgonetkaWebhook);
  registerOrganizationRoutes(app, deps);
  registerOrganizationStripeRoutes(app, deps);
  registerOrganizationFurgonetkaRoutes(app, deps);
  registerOrganizationStorageRoutes(app, deps);
  registerWorkspacePaymentSourceRoutes(app, deps);
  registerWorkspaceEmailSourceRoutes(app, {
    ...deps,
    ...(deps.marketing?.sesOnboarding === undefined ? {} : {
      sesIdentity: {
        settings: deps.marketing.sesSettings,
        credentials: deps.marketing.sesOnboarding.credentials,
        controlPlane: deps.marketing.sesOnboarding.controlPlane,
      },
    }),
  });
  registerWorkspaceInvoicingSourceRoutes(app, deps);

  app.post(API_PATHS.marketingConsentDefinitions, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingConsentDefinitionCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid consent definition payload', parsed.error.flatten())));
    return respond(await createMarketingConsentDefinition(ctxOf(c), parsed.data, {
      definitions: deps.marketing.definitions, documents: deps.marketing.documents, ids: deps.ids, clock: deps.clock,
    }));
  });

  app.get(API_PATHS.marketingConsentDefinition, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getMarketingConsentDefinition(
      ctxOf(c),
      { definitionId: c.req.param('id') },
      { definitions: deps.marketing.definitions },
    ));
  });

  app.post(API_PATHS.marketingConsentDefinitionUpdate, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingConsentDefinitionUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid consent definition payload', parsed.error.flatten())));
    return respond(await updateMarketingConsentDefinition(ctxOf(c), parsed.data, {
      definitions: deps.marketing.definitions, documents: deps.marketing.documents, ids: deps.ids, clock: deps.clock,
    }));
  });

  app.get(API_PATHS.marketingCampaigns, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const result = await listCampaignsWithEngagement(ctxOf(c), {
      campaigns: deps.marketing.campaigns,
      sends: deps.marketing.campaignSends,
    });
    const hidden = await telemetryReportsHidden(ctxOf(c), deps.telemetryStore);
    if (!hidden.ok) return respond(hidden);
    return respond(result.ok ? ok({ campaigns: hidden.value ? result.value.map(campaignWithoutStatistics) : result.value }) : result);
  });

  app.post(API_PATHS.marketingCampaigns, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingCampaignCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid campaign payload', parsed.error.flatten())));
    const result = await createCampaign(ctxOf(c), parsed.data, {
      contactAudienceDeps: deps.marketing.contactAudienceDeps,
      campaigns: deps.marketing.campaigns, audience: deps.marketing.audience,
      definitions: deps.marketing.definitions, layouts: deps.marketing.layouts,
      ids: deps.ids, clock: deps.clock, scheduler: deps.marketing.scheduler,
    });
    return respond(result.ok ? ok({ campaign: result.value }) : result);
  });

  app.post(API_PATHS.marketingCampaignSchedule, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingCampaignScheduleInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid campaign schedule payload', parsed.error.flatten())));
    const result = await scheduleCampaign(ctxOf(c), parsed.data, {
      contactAudienceDeps: deps.marketing.contactAudienceDeps,
      campaigns: deps.marketing.campaigns, audience: deps.marketing.audience,
      definitions: deps.marketing.definitions, ids: deps.ids, clock: deps.clock, scheduler: deps.marketing.scheduler,
      logger: deps.logger,
    });
    return respond(result.ok ? ok({ campaign: result.value }) : result);
  });

  app.get(API_PATHS.marketingCampaign, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const result = await getCampaignWithEngagement(
      ctxOf(c),
      { campaignId: c.req.param('id') },
      { campaigns: deps.marketing.campaigns, sends: deps.marketing.campaignSends },
    );
    const hidden = await telemetryReportsHidden(ctxOf(c), deps.telemetryStore);
    if (!hidden.ok) return respond(hidden);
    return respond(result.ok ? ok({ campaign: hidden.value ? campaignWithoutStatistics(result.value) : result.value }) : result);
  });

  registerMarketingUncertainRoutes(app, deps);

  app.post(API_PATHS.marketingCampaignUpdate, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingCampaignUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid campaign payload', parsed.error.flatten())));
    return respond(await updateMarketingCampaign(ctxOf(c), parsed.data, {
      contactAudienceDeps: deps.marketing.contactAudienceDeps,
      campaigns: deps.marketing.campaigns, definitions: deps.marketing.definitions, layouts: deps.marketing.layouts,
    }));
  });

  app.post(API_PATHS.marketingCampaignAction, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingCampaignActionInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid campaign action payload', parsed.error.flatten())));
    const campaignDeps = {
      contactAudienceDeps: deps.marketing.contactAudienceDeps,
      campaigns: deps.marketing.campaigns, audience: deps.marketing.audience, definitions: deps.marketing.definitions,
      ids: deps.ids, clock: deps.clock, scheduler: deps.marketing.scheduler,
    };
    const result = parsed.data.action === 'draft'
      ? await returnMarketingCampaignToDraft(ctxOf(c), parsed.data, campaignDeps)
      : parsed.data.action === 'cancel'
      ? await cancelCampaign(ctxOf(c), parsed.data, campaignDeps)
      : await pauseCampaign(ctxOf(c), {
        campaignId: parsed.data.campaignId, resume: parsed.data.action === 'resume',
      }, campaignDeps);
    return respond(result.ok ? ok({ campaign: result.value }) : result);
  });

  app.post(API_PATHS.marketingCampaignTest, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingCampaignActionInputSchema.pick({ campaignId: true }).safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid campaign test payload', parsed.error.flatten())));
    const surfaceLink = createSurfaceLinkResolver(deps.tenants, deps.surfaceOrigins);
    const result = await testSendCampaignToSelf(ctxOf(c), parsed.data, {
      htmlToText: deps.marketing.htmlToText, delivery: deps.marketing.delivery, marketingOutbox: deps.marketing.marketingOutbox, snsInbox: deps.marketing.snsInbox, waiter: deps.marketing.waiter,
      definitions: deps.marketing.definitions, consents: deps.marketing.marketingConsents,
      campaigns: deps.marketing.campaigns, layouts: deps.marketing.layouts, sends: deps.marketing.campaignSends,
      events: deps.marketing.events,
      audience: deps.marketing.audience, suppressions: deps.marketing.suppressions,
      unsubscribes: deps.marketing.unsubscribes, sesSettings: deps.marketing.sesSettings,
      ses: deps.marketing.marketingSes, credentials: deps.marketing.marketingCredentials, emailTransport: deps.emailTransport,
      quotaReader: deps.marketing.quotaReader, throttle: deps.marketing.throttle,
      hmac: deps.marketing.hmac, tenants: deps.tenants, ids: deps.ids, tokens: { nextToken: () => crypto.randomUUID().replaceAll('-', '') },
      clock: deps.clock, unsubscribeBaseUrl: async (tenantId: string) => `${await surfaceLink(tenantId, 'member')}/u`,
      scheduler: deps.marketing.scheduler,
      runs: deps.marketing.runs,
      outbox: { enqueue: async () => ok({ id: '' }), claimBatch: async () => ok([]), markSent: async () => ok(undefined), markFailed: async () => ok({ redacted: false }) },
    });
    return respond(result.ok ? ok({ sent: true as const }) : result);
  });

  app.post(API_PATHS.marketingCampaignAudience, async (c) => {
    if (deps.marketing?.contactAudienceDeps === undefined) return respond(err(internal('Contact audiences are not configured')));
    const parsed = marketingCampaignAudienceInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid campaign audience', parsed.error.flatten())));
    return respond(await setMarketingCampaignAudience(ctxOf(c), parsed.data, { ...deps.marketing.contactAudienceDeps, campaigns: deps.marketing.campaigns }));
  });

  app.post(API_PATHS.marketingAudiencePreview, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingAudiencePreviewInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid audience preview payload', parsed.error.flatten())));
    return respond(await previewMarketingAudience(ctxOf(c), parsed.data, {
      contactAudienceDeps: deps.marketing.contactAudienceDeps,
      definitions: deps.marketing.definitions, audience: deps.marketing.audience,
    }));
  });

  app.get(API_PATHS.marketingDocuments, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await listTenantDocuments(ctxOf(c), { documents: deps.marketing.documents }));
  });

  app.post(API_PATHS.marketingDocuments, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingDocumentCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid hosted document payload', parsed.error.flatten())));
    return respond(await createTenantDocument(ctxOf(c), parsed.data, {
      documents: deps.marketing.documents, ids: deps.ids, clock: deps.clock,
    }));
  });

  app.get(API_PATHS.marketingDocument, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getTenantDocument(ctxOf(c), { documentId: c.req.param('id') }, {
      documents: deps.marketing.documents,
    }));
  });

  app.post(API_PATHS.marketingDocumentUpdate, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingDocumentUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid hosted document payload', parsed.error.flatten())));
    return respond(await saveTenantDocumentDraft(ctxOf(c), parsed.data, {
      documents: deps.marketing.documents, ids: deps.ids, clock: deps.clock,
    }));
  });

  app.post(API_PATHS.marketingDocumentPublish, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingDocumentPublishInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid hosted document publish payload', parsed.error.flatten())));
    return respond(await publishTenantDocument(ctxOf(c), parsed.data, {
      documents: deps.marketing.documents, clock: deps.clock,
    }));
  });

  app.get(API_PATHS.marketingLayouts, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await listEmailLayouts(ctxOf(c), { layouts: deps.marketing.layouts }));
  });

  app.post(API_PATHS.marketingLayouts, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingLayoutSaveInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid e-mail layout payload', parsed.error.flatten())));
    return respond(await saveEmailLayout(ctxOf(c), parsed.data, {
      layouts: deps.marketing.layouts, ids: deps.ids, clock: deps.clock,
    }));
  });

  app.get(API_ROUTES.marketingSnsInbox.path, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await listMarketingSnsInbox(ctxOf(c), deps.marketing));
  });
  app.post(API_ROUTES.marketingSnsRetry.path, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = marketingSnsRetryInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid SNS retry input')));
    return respond(await retryMarketingSnsInbox(ctxOf(c), parsed.data, { snsInbox: deps.marketing.snsInbox, clock: deps.clock }));
  });

  app.get(API_PATHS.marketingSesSettings, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getTenantSesMarketingSettings(ctxOf(c), {
      webhookBaseUrl: sesWebhookBaseUrl,
    }, {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      pool: deps.marketing.platformTransactionalPool,
      snsDeliveries: deps.marketing.snsDeliveries,
    }));
  });

  app.get(API_PATHS.marketingReputation, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await getEmailReputation(
      ctxOf(c),
      { events: deps.marketing.events, clock: deps.clock },
    ));
  });

  app.post(API_PATHS.marketingSesSettings, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingSesSettingsUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid SES settings payload', parsed.error.flatten())));
    return respond(await updateTenantSesMarketingSettings(ctxOf(c), parsed.data, {
      settings: deps.marketing.sesSettings, emailTransport: deps.emailTransport,
      tokens: { nextToken: () => crypto.randomUUID().replaceAll('-', '') }, clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      pool: deps.marketing.platformTransactionalPool,
      snsDeliveries: deps.marketing.snsDeliveries,
      organizationSenderAccess: {
        workspaceEmailSources: deps.workspaceEmailSources,
        organizationMembers: deps.organizationMembers,
      },
      ...(deps.marketing.sesOnboarding === undefined ? {} : {
        sesOnboarding: {
          credentials: deps.marketing.sesOnboarding.credentials,
          controlPlane: deps.marketing.sesOnboarding.controlPlane,
        },
      }),
    }));
  });

  app.post(API_PATHS.marketingSesOnboarding, async (c) => {
    if (deps.marketing?.sesOnboarding === undefined) {
      return respond(err(internal('SES onboarding is not configured')));
    }
    return respond(await pollSesOnboarding(ctxOf(c), {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      credentials: deps.marketing.sesOnboarding.credentials,
      controlPlane: deps.marketing.sesOnboarding.controlPlane,
      clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      logger: deps.logger,
      organizationSenderAccess: {
        workspaceEmailSources: deps.workspaceEmailSources,
        organizationMembers: deps.organizationMembers,
      },
    }));
  });

  app.get(API_PATHS.marketingSesIdentities, async (c) => {
    if (deps.marketing?.sesOnboarding === undefined) {
      return respond(err(internal('SES onboarding is not configured')));
    }
    return respond(await listSesIdentities({ identity: c.get('identity') }, {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      credentials: deps.marketing.sesOnboarding.credentials,
      controlPlane: deps.marketing.sesOnboarding.controlPlane,
      clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      logger: deps.logger,
    }));
  });

  app.post(API_PATHS.marketingSesIdentityStart, async (c) => {
    if (deps.marketing?.sesOnboarding === undefined) {
      return respond(err(internal('SES onboarding is not configured')));
    }
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingSesIdentityStartInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid SES identity payload', parsed.error.flatten())));
    return respond(await startSesIdentityVerification(ctxOf(c), parsed.data, {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      credentials: deps.marketing.sesOnboarding.credentials,
      controlPlane: deps.marketing.sesOnboarding.controlPlane,
      clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      logger: deps.logger,
      organizationSenderAccess: {
        workspaceEmailSources: deps.workspaceEmailSources,
        organizationMembers: deps.organizationMembers,
      },
    }));
  });

  app.post(API_PATHS.marketingSesProvision, async (c) => {
    if (deps.marketing?.sesOnboarding === undefined) {
      return respond(err(internal('SES onboarding is not configured')));
    }
    return respond(await provisionSesInfrastructure(ctxOf(c), {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      credentials: deps.marketing.sesOnboarding.credentials,
      controlPlane: deps.marketing.sesOnboarding.controlPlane,
      clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      logger: deps.logger,
      organizationSenderAccess: {
        workspaceEmailSources: deps.workspaceEmailSources,
        organizationMembers: deps.organizationMembers,
      },
    }));
  });

  app.post(API_PATHS.marketingSesSimulator, async (c) => {
    if (deps.marketing?.sesOnboarding === undefined) {
      return respond(err(internal('SES onboarding is not configured')));
    }
    return respond(await sendSesSimulatorTest(ctxOf(c), {
      settings: deps.marketing.sesSettings,
      emailTransport: deps.emailTransport,
      credentials: deps.marketing.sesOnboarding.credentials,
      controlPlane: deps.marketing.sesOnboarding.controlPlane,
      clock: deps.clock,
      webhookBaseUrl: sesWebhookBaseUrl,
      logger: deps.logger,
      organizationSenderAccess: {
        workspaceEmailSources: deps.workspaceEmailSources,
        organizationMembers: deps.organizationMembers,
      },
    }));
  });

  app.get(API_PATHS.marketingStaffSuppressions, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const tenant = authorizeRequiredTenant(ctxOf(c), 'marketing:suppression:read');
    if (!tenant.ok) return respond(tenant);
    return respond(ok(await deps.marketing.suppressions.list(tenant.value, { limit: 100 })));
  });

  app.get(API_PATHS.emailSendsExport, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = emailSendsExportQuerySchema.safeParse({
      format: c.req.query('format'),
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('deliveryStatus') === undefined ? {} : { deliveryStatus: c.req.query('deliveryStatus') }),
      ...(c.req.query('transport') === undefined ? {} : { transport: c.req.query('transport') }),
      ...(c.req.query('contactId') === undefined ? {} : { contactId: c.req.query('contactId') }),
      ...(c.req.query('campaignId') === undefined ? {} : { campaignId: c.req.query('campaignId') }),
      ...(c.req.query('runId') === undefined ? {} : { runId: c.req.query('runId') }),
      ...(c.req.query('sourceApp') === undefined ? {} : { sourceApp: c.req.query('sourceApp') }),
      ...(c.req.query('recipient') === undefined ? {} : { recipient: c.req.query('recipient') }),
      ...(c.req.query('search') === undefined ? {} : { search: c.req.query('search') }),
    });
    if (!parsed.success) return respond(err(validation('Invalid e-mail sends export query', parsed.error.flatten())));
    return respond(await exportEmailSends(
      ctxOf(c),
      parsed.data,
      { sends: deps.marketing.emailSends },
    ));
  });

  app.get(API_PATHS.emailSends, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const parsed = emailSendsQuerySchema.safeParse({
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('deliveryStatus') === undefined ? {} : { deliveryStatus: c.req.query('deliveryStatus') }),
      ...(c.req.query('transport') === undefined ? {} : { transport: c.req.query('transport') }),
      ...(c.req.query('contactId') === undefined ? {} : { contactId: c.req.query('contactId') }),
      ...(c.req.query('campaignId') === undefined ? {} : { campaignId: c.req.query('campaignId') }),
      ...(c.req.query('runId') === undefined ? {} : { runId: c.req.query('runId') }),
      ...(c.req.query('sourceApp') === undefined ? {} : { sourceApp: c.req.query('sourceApp') }),
      ...(c.req.query('recipient') === undefined ? {} : { recipient: c.req.query('recipient') }),
      ...(c.req.query('search') === undefined ? {} : { search: c.req.query('search') }),
      ...(c.req.query('cursor') === undefined ? {} : { cursor: c.req.query('cursor') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    });
    if (!parsed.success) return respond(err(validation('Invalid e-mail sends query', parsed.error.flatten())));
    return respond(await listEmailSends(
      ctxOf(c),
      parsed.data,
      { sends: deps.marketing.emailSends },
    ));
  });

  app.get(API_PATHS.emailSend, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const kind = z.enum(['transactional', 'marketing']).safeParse(c.req.param('kind'));
    if (!kind.success) return respond(err(validation('Invalid e-mail kind', kind.error.flatten())));
    const personContext = emailSendPersonContextSchema.safeParse(c.req.query());
    if (!personContext.success) return respond(err(validation('Invalid e-mail send context', personContext.error.flatten())));
    const result = await getEmailSend(
      ctxOf(c),
      { kind: kind.data, id: c.req.param('id'), context: personContext.data },
      { sends: deps.marketing.emailSends, events: deps.marketing.events },
    );
    const hidden = await telemetryDeliveryEngagementHidden(ctxOf(c), deps.telemetryStore);
    if (!hidden.ok) return respond(hidden);
    return respond(result.ok && hidden.value ? ok(sendWithoutEngagement(result.value)) : result);
  });

  app.get(API_PATHS.memberEmailSends, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    return respond(await listMemberEmailSends(
      ctxOf(c),
      { memberId: c.req.param('id') },
      { sends: deps.marketing.emailSends, members: deps.members },
    ));
  });

  app.post(API_PATHS.marketingStaffSuppressions, async (c) => {
    if (deps.marketing === undefined) return respond(err(internal('Marketing e-mail is not configured')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = marketingSuppressionCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid suppression payload', parsed.error.flatten())));
    const result = await addManualSuppression(ctxOf(c), parsed.data, {
      suppressions: deps.marketing.suppressions, hmac: deps.marketing.hmac, ids: deps.ids, clock: deps.clock,
    });
    return respond(result.ok ? ok({ suppression: result.value }) : result);
  });

  app.get(API_PATHS.me, async (c) => {
    const denial = authorize(ctxOf(c), 'tenant:list-own', { asImpersonationActor: true });
    if (denial !== null) return respond(err(denial));
    const identity = c.get('identity');
    const security = c.get('impersonation') === undefined
      ? await deps.accountSecurity.read(identity.userId)
      : { hasPassword: false, twoFactorEnabled: false };
    return respond(
      ok({
        tenantAccess: identity.tenantAccess,
        userId: identity.userId,
        email: identity.email,
        name: identity.name,
        emailVerified: identity.emailVerified,
        hasPassword: security.hasPassword,
        twoFactorEnabled: security.twoFactorEnabled,
        avatarUrl: avatarUrlFor(identity.image),
        tenant:
          identity.tenantId &&
            identity.tenantSlug &&
            identity.tenantName &&
            (identity.staffRole || identity.memberId)
            ? {
              id: identity.tenantId,
              slug: identity.tenantSlug,
              name: identity.tenantName,
              staffRole: identity.staffRole,
              memberId: identity.memberId,
              displayName: identity.memberDisplayName,
              banned: identity.memberBannedAt !== null,
              dmOptOut: identity.memberDmOptOutAt !== null,
              language: identity.memberLanguage,
              videoAutoplay: identity.memberVideoAutoplay,
            }
            : null,
        impersonation: impersonationOf(c.get('impersonation')),
      }),
    );
  });

  app.post(API_PATHS.impersonationStart, async (c) => {
    const parsed = impersonationStartRequestSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) {
      return respond(err(validation('Invalid impersonation payload', parsed.error.flatten())));
    }
    const sessionId = c.get('sessionId');
    if (sessionId === undefined) return respond(err(unauthorized()));
    const started = await startImpersonation(
      ctxOf(c),
      { ...parsed.data, actorSessionId: sessionId },
      impersonationDeps(deps),
    );
    if (!started.ok) return respond(started);
    c.set('impersonationCookie', { kind: 'set', token: started.value.token });
    return respond(ok({ impersonation: started.value.impersonation }));
  });

  app.post(API_PATHS.impersonationStop, async (c) => {
    const stopped = await stopImpersonation(ctxOf(c), impersonationDeps(deps));
    c.set('impersonationCookie', { kind: 'clear' });
    return respond(stopped);
  });

  app.get(API_PATHS.tenantAuditEvents, async (c) => {
    const parsed = tenantAuditEventsQuerySchema.safeParse({
      ...(c.req.query('cursor') === undefined ? {} : { cursor: c.req.query('cursor') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    });
    if (!parsed.success) {
      return respond(err(validation('Invalid audit events query', parsed.error.flatten())));
    }
    return respond(await listTenantAuditEvents(ctxOf(c), parsed.data, impersonationDeps(deps)));
  });

  app.post(API_PATHS.meProfile, async (c) => {
    const parsed = meProfileUpdateInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) {
      return respond(err(validation('Invalid profile payload', parsed.error.flatten())));
    }
    return respond(await updateMyProfile(
      ctxOf(c),
      parsed.data,
      { members: deps.members, clock: deps.clock },
    ));
  });

  app.post(API_PATHS.avatarUpload, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    return respondImageAssetUpload(beginAvatarUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.avatarComplete, async (c) => {
    const parsed = imageAssetCompleteRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return respond(err(validation('Invalid avatar completion', parsed.error.flatten())));
    }
    return respond(await completeAvatarUpload(ctxOf(c), parsed.data, {
      logger: deps.logger,
      avatars: deps.accountAvatars,
      avatarImages: deps.avatarImages,
      secretResolver: deps.secretResolver,
      storage: deps.storage,
    }));
  });

  app.post(API_PATHS.avatarRemove, async (c) =>
    respond(await removeAvatar(ctxOf(c), {
      avatars: deps.accountAvatars,
      secretResolver: deps.secretResolver,
      storage: deps.storage,
    })));

  app.get(API_PATHS.accountSessions, async (c) => respond(await listMyAccountSessions(
    ctxOf(c),
    { currentSessionId: c.get('sessionId') ?? '' },
    { auth: deps.authPort },
  )));

  app.post(API_PATHS.accountSessionRevoke, async (c) => {
    const parsed = accountSessionRevokeInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) {
      return respond(err(validation('Invalid session payload', parsed.error.flatten())));
    }
    return respond(await revokeMyAccountSession(
      ctxOf(c),
      { sessionId: parsed.data.sessionId, currentSessionId: c.get('sessionId') ?? '' },
      { auth: deps.authPort },
    ));
  });

  app.post(API_PATHS.accountSessionsRevokeOthers, async (c) => respond(
    await revokeMyOtherAccountSessions(
      ctxOf(c),
      { currentSessionId: c.get('sessionId') ?? '' },
      { auth: deps.authPort },
    ),
  ));

  app.get(API_PATHS.memberBillingOrders, async (c) => {
    const parsed = memberBillingOrdersQuerySchema.safeParse({
      page: c.req.query('page'),
      pageSize: c.req.query('pageSize'),
    });
    if (!parsed.success) return respond(err(validation('Invalid billing-order query', parsed.error.flatten())));
    return respond(await listMemberBillingOrders(
      ctxOf(c),
      parsed.data,
      { orders: deps.orders },
    ));
  });

  app.get(API_PATHS.memberDataExport, async (c) => {
    if (deps.marketing === undefined) {
      return respond(err(internal('Marketing repositories are not configured')));
    }
    return respond(
      await exportMyData(
        ctxOf(c),
        {
          members: deps.members,
          grants: deps.grants,
          subscriptions: deps.subscriptions,
          orders: deps.orders,
          invoices: deps.invoices,
          progress: deps.progress,
          posts: deps.posts,
          consents: deps.consents,
          marketingConsents: deps.marketing.marketingConsents,
          clock: deps.clock,
        },
      ),
    );
  });

  app.get(API_PATHS.memberErasureRequest, async (c) => {
    const result = await getMyErasureRequest(
      ctxOf(c),
      {
        members: deps.members,
        erasureRequests: deps.erasureRequests,
        ids: deps.ids,
        clock: deps.clock,
      },
    );
    return respond(result.ok ? ok({ request: result.value }) : result);
  });

  app.post(API_PATHS.memberErasureRequest, async (c) => {
    const parsed = memberErasureRequestCreateInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) {
      return respond(err(validation('Invalid erasure request', parsed.error.flatten())));
    }
    const result = await requestMyErasure(
      ctxOf(c),
      {
        confirmEmail: parsed.data.confirmEmail,
        ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
      },
      {
        members: deps.members,
        erasureRequests: deps.erasureRequests,
        ids: deps.ids,
        clock: deps.clock,
        notifications: {
          surfaceOrigins: deps.surfaceOrigins,
          tenants: deps.tenants,
          tenantAccess: deps.tenantAccess,
          emailOutbox: deps.emailOutbox,
          dispatchEmail: deps.dispatchEmail,
        },
      },
    );
    return respond(result.ok ? ok({ request: result.value }) : result);
  });

  app.delete(API_PATHS.memberErasureRequest, async (c) => {
    const result = await cancelMyErasureRequest(
      ctxOf(c),
      {
        members: deps.members,
        erasureRequests: deps.erasureRequests,
        ids: deps.ids,
        clock: deps.clock,
      },
    );
    return respond(result.ok ? ok({ request: result.value }) : result);
  });

  app.get(API_PATHS.memberErasureRequests, async (c) => {
    const parsed = memberErasureRequestsQuerySchema.safeParse({
      status: c.req.query('status'),
    });
    if (!parsed.success) {
      return respond(err(validation('Invalid erasure request query', parsed.error.flatten())));
    }
    const result = await listErasureRequests(
      ctxOf(c),
      parsed.data.status === undefined ? {} : { status: parsed.data.status },
      { erasureRequests: deps.erasureRequests },
    );
    return respond(result.ok ? ok({ requests: result.value }) : result);
  });

  app.post(API_PATHS.memberErasureReject, async (c) => {
    const parsed = memberErasureRejectInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) {
      return respond(err(validation('Invalid erasure rejection', parsed.error.flatten())));
    }
    const result = await rejectErasureRequest(
      ctxOf(c),
      { requestId: c.req.param('requestId'), note: parsed.data.note },
      { erasureRequests: deps.erasureRequests, ids: deps.ids, clock: deps.clock },
    );
    return respond(result.ok ? ok({ request: result.value }) : result);
  });

  app.get(API_PATHS.tenants, async (c) => {
    const result = await listMyTenants(ctxOf(c), deps);
    return respond(result);
  });

  app.get(API_PATHS.products, async (c) => {
    const result = await listProducts(ctxOf(c), deps);
    if (!result.ok) return respond(result);
    const stock = await listProductStock(ctxOf(c), result.value.map((product) => product.id), deps);
    return respond(stock.ok ? ok({ products: result.value, stock: stock.value }) : stock);
  });

  app.get(API_PATHS.productDownloadAssets, async (c) => {
    const result = await listProductDownloadAssets(
      ctxOf(c),
      c.req.param('productId'),
      deps,
    );
    return respond(result.ok
      ? ok({
          assets: result.value.map((asset) => productDownloadMetadata(asset, deps.personalisationMaxBytes)),
          personalisationMaxBytes: deps.personalisationMaxBytes,
        })
      : result);
  });

  app.post(API_PATHS.productDownloadUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productDownloadUploadRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid download payload', parsed.error.flatten())));
    const result = await beginProductDownloadUpload(
      ctxOf(c),
      c.req.param('productId'),
      parsed.data,
      deps,
    );
    return respond(result.ok
      ? ok({
          asset: productDownloadMetadata(result.value.asset, deps.personalisationMaxBytes),
          upload: {
            url: result.value.uploadUrl,
            headers: { 'content-type': result.value.asset.contentType },
            expiresAt: result.value.expiresAt,
          },
        })
      : result);
  });

  app.post(API_PATHS.productDownloadComplete, async (c) => {
    const raw = await c.req.text();
    let body: unknown = {};
    if (raw.trim() !== '') {
      try {
        body = JSON.parse(raw);
      } catch {
        return respond(err(validation('Invalid version details')));
      }
    }
    const parsed = productDownloadCompleteRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid version details', parsed.error.flatten())));
    const result = await completeProductDownloadUpload(
      ctxOf(c),
      c.req.param('productId'),
      c.req.param('assetId'),
      deps,
      parsed.data,
    );
    return respond(result.ok ? ok({ asset: productDownloadMetadata(result.value, deps.personalisationMaxBytes) }) : result);
  });

  app.delete(API_PATHS.productDownloadDelete, async (c) => {
    return respond(await deleteProductDownloadAsset(
      ctxOf(c),
      c.req.param('productId'),
      c.req.param('assetId'),
      deps,
    ));
  });

  app.get(API_PATHS.memberNavigation, async (c) => {
    const result = await getMemberNavigation(ctxOf(c), deps);
    return respond(result.ok ? ok({ navigation: result.value }) : result);
  });

  app.get(API_PATHS.memberHomeFeed, async (c) => {
    const parsed = memberHomeFeedGetInputSchema.safeParse({
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid home feed query', parsed.error.flatten())));
    const result = await getMemberHomeFeed(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ feed: result.value }) : result);
  });

  app.post(API_PATHS.courseCoverUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetUpload(beginCourseCoverUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.courseCoverComplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetCompletion(completeCourseCoverUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.productCoverUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetUpload(beginProductCoverUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.productCoverComplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetCompletion(completeProductCoverUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.productImageUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetUpload(beginProductImageUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.productImageComplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetCompletion(completeProductImageUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.brandingAssetUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetUpload(beginBrandingAssetUpload, ctxOf(c), body, deps);
  });

  app.post(API_PATHS.brandingAssetComplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    return respondImageAssetCompletion(completeBrandingAssetUpload, ctxOf(c), body, deps);
  });

  app.get(API_PATHS.myProducts, async (c) => {
    const result = await listMyProducts(ctxOf(c), deps);
    return respond(
      result.ok
        ? ok({
          products: result.value.map((product) => ({
            id: product.id,
            type: product.type,
            title: product.title,
            description: product.description,
            accessItems: product.accessItems,
            priceCents: product.priceCents,
            currency: product.currency,
            purchasable: product.purchasable,
            ...(product.shippedTo == null ? {} : { shippedTo: product.shippedTo }),
            ...(product.fulfilment === undefined ? {} : { fulfilment: product.fulfilment }),
            ...(product.quantity === undefined ? {} : { quantity: product.quantity }),
            grantStatus: product.grantStatus,
            grantStartsAt: product.grantStartsAt,
            grantExpiresAt: product.grantExpiresAt,
            subscription: product.subscription,
            downloads: product.downloads.map((download) => productDownloadView(download, deps.personalisationMaxBytes)),
          })),
        })
        : result,
    );
  });

  app.get(API_PATHS.downloadCopies, async (c) => respond(await listDownloadCopies(ctxOf(c), c.req.query(), deps)));

  app.get(API_PATHS.memberProductDownload, async (c) => {
    const result = await getProductDownload(
      ctxOf(c),
      c.req.param('productId'),
      c.req.param('assetId'),
      deps,
    );
    if (!result.ok) return respond(result);
    c.header('Cache-Control', 'no-store');
    if (result.value.kind === 'redirect') return c.redirect(result.value.url, 302);
    return new Response(new Uint8Array(result.value.bytes), {
      headers: {
        'Content-Type': result.value.contentType,
        'Content-Disposition': `attachment; filename="${result.value.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(result.value.fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}`,
        'Content-Length': String(result.value.bytes.byteLength),
        'Cache-Control': 'no-store',
      },
    });
  });

  app.get(API_PATHS.members, async (c) => {
    const result = await listMembers(ctxOf(c), deps);
    return respond(result.ok ? ok({ members: result.value }) : result);
  });

  app.post(API_PATHS.memberCreate, async (c) => {
    const parsed = memberCreateInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid member creation payload', parsed.error.flatten())));
    return respond(await createMember(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.membersExport, async (c) => {
    const format = memberExportFormatSchema.safeParse(c.req.query('format'));
    if (!format.success) {
      return respond(err(validation('Query parameter "format" must be "csv" or "json"')));
    }
    return respond(await exportMembers(ctxOf(c), { format: format.data }, deps));
  });

  app.post(API_PATHS.memberBan, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = memberBanInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid member ban payload', parsed.error.flatten())));
    const result = await setMemberBanned(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ member: result.value }) : result);
  });

  app.post(API_PATHS.memberEmailChange, async (c) => {
    return respond(await changeMemberEmail(ctxOf(c), await readJson(c.req.raw), deps));
  });

  app.post(API_PATHS.memberAccessTransfer, async (c) => {
    return respond(await transferMemberAccess(ctxOf(c), await readJson(c.req.raw), deps));
  });

  app.get(API_PATHS.memberGrants, async (c) => {
    const result = await listMemberGrants(ctxOf(c), c.req.param('memberId'), deps);
    return respond(result.ok ? ok({ grants: result.value }) : result);
  });

  app.get(API_PATHS.memberCommerce, async (c) => {
    const result = await getMemberCommerceOverview(
      ctxOf(c),
      { memberId: c.req.param('memberId') },
      deps,
    );
    return respond(result);
  });

  app.get(API_PATHS.memberTimeline, async (c) => {
    const result = await listMemberTimeline(
      ctxOf(c),
      { memberId: c.req.param('memberId') },
      deps,
    );
    return respond(result.ok ? ok({ events: result.value }) : result);
  });

  app.get(API_PATHS.memberLearningSummary, async (c) => {
    const result = await getMemberLearningSummary(
      ctxOf(c),
      c.req.param('memberId'),
      deps,
    );
    return respond(result.ok ? ok({ summary: result.value }) : result);
  });

  app.post(API_PATHS.memberProgressReset, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = memberProgressResetInputSchema.safeParse(
      typeof body === 'object' && body !== null
        ? { ...body, memberId: c.req.param('memberId') }
        : { memberId: c.req.param('memberId') },
    );
    if (!parsed.success) return respond(err(validation('Invalid progress reset payload', parsed.error.flatten())));
    const result = await resetMemberCourseProgress(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ reset: result.value }) : result);
  });

  app.delete(API_PATHS.memberRemove, async (c) => {
    const parsed = memberRemoveInputSchema.safeParse({ memberId: c.req.param('memberId') });
    if (!parsed.success) return respond(err(validation('Invalid member id', parsed.error.flatten())));
    return respond(await removeMember(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.adoptStripeSubscription, async (c) => {
    const parsed = adoptStripeSubscriptionRequestSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid subscription adoption payload')));
    return respond(await adoptStripeSubscription(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.listStripeSubscriptions, async (c) => {
    const parsed = listStripeSubscriptionsInputSchema.safeParse({ ...c.req.query(), ...(c.req.query('unadopted') === undefined ? {} : { unadopted: c.req.query('unadopted') === 'true' ? true : c.req.query('unadopted') === 'false' ? false : c.req.query('unadopted') }) });
    if (!parsed.success) return respond(err(validation('Invalid Stripe subscription query')));
    return respond(await listStripeSubscriptions(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.grantsCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = grantCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid grant payload', parsed.error.flatten())));
    return respond(await grantProductToMember(ctxOf(c), parsed.data, deps));
  });

  app.delete(API_PATHS.grantRevoke, async (c) => {
    const parsed = grantRevokeInputSchema.safeParse({ grantId: c.req.param('grantId') });
    if (!parsed.success) return respond(err(validation('Invalid grant id', parsed.error.flatten())));
    return respond(await revokeGrant(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.apiKeys, async (c) => {
    const result = await listTenantApiKeys(ctxOf(c), deps);
    return respond(result.ok ? ok({ apiKeys: result.value }) : result);
  });

  app.post(API_PATHS.apiKeys, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = apiKeyCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid API key payload', parsed.error.flatten())));
    const result = await createTenantApiKey(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ apiKey: result.value.apiKey, secret: result.value.secret }) : result);
  });

  app.delete(API_PATHS.apiKeyRevoke, async (c) => {
    const parsed = apiKeyRevokeInputSchema.safeParse({ id: c.req.param('id') });
    if (!parsed.success) return respond(err(validation('Invalid API key id', parsed.error.flatten())));
    const result = await revokeTenantApiKey(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ apiKey: result.value }) : result);
  });

  app.get(API_PATHS.apiKeysShopManagement, async (c) => {
    const result = await listShopManagementKeys(ctxOf(c), deps);
    return respond(result.ok ? ok({ apiKeys: result.value }) : result);
  });

  app.post(API_PATHS.apiKeysShopManagement, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = apiKeysShopManagementCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid shop management key payload', parsed.error.flatten())));
    return respond(await createShopManagementKey(ctxOf(c), parsed.data, deps));
  });

  app.delete(API_PATHS.apiKeysShopManagementRevoke, async (c) => {
    const parsed = apiKeysShopManagementRevokeInputSchema.safeParse({ id: c.req.param('id') });
    if (!parsed.success) return respond(err(validation('Invalid shop management key id', parsed.error.flatten())));
    const result = await revokeShopManagementKey(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ apiKey: result.value }) : result);
  });

  app.post(API_PATHS.apiKeysShopManagementPurge, async (c) =>
    respond(await purgeShopManagementKeys(ctxOf(c), deps)));

  app.get(API_PATHS.apiKeysShopManagementEvents, async (c) => {
    const parsed = apiKeysShopManagementEventsQuerySchema.safeParse({
      keyId: c.req.query('keyId'),
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) return respond(err(validation('Invalid shop management key event query', parsed.error.flatten())));
    return respond(await listShopManagementKeyEvents(
      ctxOf(c),
      {
        limit: parsed.data.limit,
        ...(parsed.data.keyId === undefined ? {} : { apiKeyId: parsed.data.keyId }),
        ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      },
      deps,
    ));
  });

  registerApplicationKeyRoutes(app, deps);

  app.get(API_PATHS.apiKeyImportAudit, async (c) => {
    const parsed = apiKeyImportAuditQuerySchema.safeParse({
      id: c.req.param('id'),
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit'),
    });
    if (!parsed.success) return respond(err(validation('Invalid import audit query', parsed.error.flatten())));
    return respond(await listImportAuditForApiKey(
      ctxOf(c),
      {
        id: parsed.data.id,
        limit: parsed.data.limit,
        ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
      },
      deps,
    ));
  });

  app.get(API_PATHS.tenantSecrets, async (c) =>
    respond(await getTenantSecretsMasked(ctxOf(c), deps)),
  );

  app.post(API_PATHS.tenantSecrets, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantSecretSetInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid secret payload', parsed.error.flatten())));
    const marketing = deps.marketing;
    const result = await setTenantSecret(ctxOf(c), parsed.data, {
      ...deps,
      ...(marketing?.sesOnboarding === undefined ? {} : {
        sesIdentity: {
          settings: marketing.sesSettings,
          emailTransport: deps.emailTransport,
          credentials: marketing.sesOnboarding.credentials,
          controlPlane: marketing.sesOnboarding.controlPlane,
          webhookBaseUrl: sesWebhookBaseUrl,
        },
      }),
    });
    return respond(result.ok ? ok({ secret: result.value }) : result);
  });

  app.delete(API_PATHS.tenantSecretDelete, async (c) => {
    const parsed = tenantSecretDeleteInputSchema.safeParse({ key: c.req.param('key') });
    if (!parsed.success) return respond(err(validation('Invalid secret key', parsed.error.flatten())));
    const result = await deleteTenantSecret(ctxOf(c), parsed.data.key, deps);
    return respond(result.ok ? ok({ key: result.value.key }) : result);
  });

  app.get(API_PATHS.memberSettings, async (c) => {
    const result = await getMemberSettings(ctxOf(c), deps);
    return respond(result);
  });

  app.get(API_PATHS.tenantSettings, async (c) => {
    const result = await getTenantSettings(ctxOf(c), deps);
    return respond(result.ok ? ok(result.value) : result);
  });

  const tenantRoutingDeps = {
    tenantDomains: deps.tenantDomains,
    storageCorsCache: deps.storageCorsCache,
    routing: {
      appBaseUrl: deps.appBaseUrl,
      baseDomain: deps.baseDomain,
      singleTenantMode: deps.singleTenantMode,
    },
    customDomainTarget: deps.customDomainTarget,
    customDomainApexARecord: deps.customDomainApexARecord,
  };
  const marketing = deps.marketing;
  const sesOnboarding = marketing?.sesOnboarding;
  const tenantDomainDeps = {
    ...tenantRoutingDeps,
    domainEvents: deps.tenantDomainEvents,
    provisioner: deps.domainProvisioner,
    rateLimit: deps.rateLimitBuckets,
    notifications: deps.notifications,
    tenantAccess: deps.tenantAccess,
    realtimeBus: deps.realtimeBus,
    ids: deps.ids,
    clock: deps.clock,
    storage: deps.storage,
    secretResolver: deps.secretResolver,
    surfaceOrigins: deps.surfaceOrigins,
    logger: deps.logger,
    ...(marketing === undefined || sesOnboarding === undefined ? {} : {
      resubscribeSesWebhookAfterDomainRemoval: (tenantId: string, domain: string) =>
        resubscribeSesWebhookAfterDomainRemoval(tenantId, domain, {
          settings: marketing.sesSettings,
          emailTransport: deps.emailTransport,
          credentials: sesOnboarding.credentials,
          controlPlane: sesOnboarding.controlPlane,
          clock: deps.clock,
          webhookBaseUrl: sesWebhookBaseUrl,
          logger: deps.logger,
        }),
    }),
  };

  const tenantTeamDeps = {
    surfaceOrigins: deps.surfaceOrigins,
    team: deps.team,
    authPort: deps.authPort,
    tenants: deps.tenants,
    ids: deps.ids,
    clock: deps.clock,
  };

  app.get(API_PATHS.tenantTeam, async (c) =>
    respond(await listTenantTeam(ctxOf(c), tenantTeamDeps)));

  app.post(API_PATHS.tenantTeamAdd, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantTeamAddSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid team payload', parsed.error.flatten())));
    return respond(await addTenantAdmin(ctxOf(c), parsed.data, tenantTeamDeps));
  });

  app.post(API_PATHS.tenantTeamRemove, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantTeamRemoveSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid team payload', parsed.error.flatten())));
    return respond(await removeTenantAdmin(ctxOf(c), parsed.data, tenantTeamDeps));
  });

  const tenantRedirectDeps = {
    redirects: deps.redirects,
    courses: deps.courses,
    modules: deps.modules,
    lessons: deps.lessons,
    auditEvents: deps.auditEvents,
    ids: deps.ids,
    clock: deps.clock,
  };

  app.get(API_PATHS.tenantRedirects, async (c) => {
    const search = c.req.query('search')?.trim();
    const query = tenantRedirectsQuerySchema.safeParse({
      ...(search === undefined || search === '' ? {} : { search }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
      ...(c.req.query('offset') === undefined ? {} : { offset: c.req.query('offset') }),
    });
    if (!query.success) return respond(err(validation('Invalid redirect query', query.error.flatten())));
    const result = await listTenantRedirects(ctxOf(c), query.data, { redirects: deps.redirects });
    return respond(result.ok ? ok(result.value) : result);
  });

  app.post(API_PATHS.tenantRedirectCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantRedirectCreateSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid redirect payload', parsed.error.flatten())));
    const result = await createTenantRedirect(ctxOf(c), parsed.data, tenantRedirectDeps);
    return respond(result.ok ? ok({ redirect: result.value }) : result);
  });

  app.post(API_PATHS.tenantRedirectUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantRedirectUpdateSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid redirect payload', parsed.error.flatten())));
    const result = await updateTenantRedirect(ctxOf(c), parsed.data, tenantRedirectDeps);
    return respond(result.ok ? ok({ redirect: result.value }) : result);
  });

  app.post(API_PATHS.tenantRedirectDelete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantRedirectDeleteSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid redirect payload', parsed.error.flatten())));
    const result = await deleteTenantRedirect(ctxOf(c), parsed.data, tenantRedirectDeps);
    return respond(result.ok ? ok(result.value) : result);
  });

  app.get(API_PATHS.tenantRouting, async (c) => {
    const result = await getTenantRouting({ identity: c.get('identity') }, tenantRoutingDeps);
    return respond(result.ok ? ok({ routing: result.value }) : result);
  });

  const parseTenantDomainInput = async (c: Context<AppVars>) => {
    const body: unknown = await readJson(c.req.raw);
    return tenantDomainInputSchema.safeParse(body);
  };

  app.post(API_PATHS.tenantDomainAdd, async (c) => {
    const parsed = await parseTenantDomainInput(c);
    if (!parsed.success) return respond(err(validation('Invalid domain payload', parsed.error.flatten())));
    const result = await addTenantDomain(ctxOf(c), parsed.data, tenantDomainDeps);
    return respond(result.ok ? ok({ routing: result.value }) : result);
  });

  app.post(API_PATHS.tenantDomainCheck, async (c) => {
    const parsed = await parseTenantDomainInput(c);
    if (!parsed.success) return respond(err(validation('Invalid domain payload', parsed.error.flatten())));
    const result = await checkTenantDomain(ctxOf(c), parsed.data, tenantDomainDeps);
    return respond(result.ok ? ok({ routing: result.value }) : result);
  });

  app.post(API_PATHS.tenantDomainStorageCorsCheck, async (c) => {
    const parsed = await parseTenantDomainInput(c);
    if (!parsed.success) return respond(err(validation('Invalid domain payload', parsed.error.flatten())));
    const result = await checkTenantDomainStorageCors(ctxOf(c), parsed.data, tenantDomainDeps);
    return respond(result.ok ? ok({ routing: result.value }) : result);
  });

  app.post(API_PATHS.tenantDomainRemove, async (c) => {
    const parsed = await parseTenantDomainInput(c);
    if (!parsed.success) return respond(err(validation('Invalid domain payload', parsed.error.flatten())));
    const result = await removeTenantDomain(
      ctxOf(c),
      { ...parsed.data, requestHost: new URL(c.req.url).hostname },
      tenantDomainDeps,
    );
    return respond(result.ok ? ok(result.value) : result);
  });

  const surfaceAssignmentDeps = {
    surfaceAssignments: deps.surfaceAssignments,
    tenantDomains: deps.tenantDomains,
    surfaceOrigins: deps.surfaceOrigins,
    routing: tenantRoutingDeps.routing,
    ids: deps.ids,
    clock: deps.clock,
  };

  app.get(API_PATHS.surfaceAssignments, async (c) => {
    const result = await getSurfaceAssignments(ctxOf(c), surfaceAssignmentDeps);
    return respond(result.ok ? ok({ surfaces: result.value }) : result);
  });

  app.post(API_PATHS.surfaceAssignmentSet, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = surfaceAssignmentSetSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid surface assignment payload', parsed.error.flatten())));
    const result = await setSurfaceAssignment(ctxOf(c), parsed.data, surfaceAssignmentDeps);
    return respond(result.ok ? ok({ surfaces: result.value }) : result);
  });

  app.post(API_PATHS.surfaceAssignmentClear, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = surfaceAssignmentClearSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid surface assignment payload', parsed.error.flatten())));
    const result = await clearSurfaceAssignment(ctxOf(c), parsed.data, surfaceAssignmentDeps);
    return respond(result.ok ? ok({ surfaces: result.value }) : result);
  });

  app.post(API_PATHS.tenantSettingsUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = tenantSettingsUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid tenant settings payload', parsed.error.flatten())));
    const result = await updateTenantSettings(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ settings: result.value }) : result);
  });

  app.get(API_PATHS.onboarding, async (c) => {
    const result = await getCreatorOnboarding(ctxOf(c), deps);
    return respond(result.ok ? ok({ onboarding: result.value }) : result);
  });

  app.post(API_PATHS.onboardingDismiss, async (c) => {
    const result = await dismissCreatorOnboarding(ctxOf(c), deps);
    return respond(result.ok ? ok({ onboarding: result.value }) : result);
  });

  app.get(API_PATHS.onboardingSetup, async (c) => {
    const result = await getTenantSetupReadiness(ctxOf(c), {
      tenants: deps.tenants,
      tenantSecrets: deps.tenantSecrets,
      paymentSource: deps.paymentSource,
      spaces: deps.spaces,
      emailTransport: deps.emailTransport,
      configSources: deps.configSources,
    });
    return respond(result.ok ? ok({ setup: result.value }) : result);
  });

  app.post(API_PATHS.integrationTest, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = integrationTestInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid integration test payload', parsed.error.flatten())));
    return respond(await testIntegration(
      ctxOf(c),
      parsed.data,
      {
        appBaseUrl: deps.appBaseUrl,
        corsOrigins: await probeCorsOrigins(c.req, deps),
        baseDomain: deps.baseDomain,
        singleTenantMode: deps.singleTenantMode,
        surfaceOrigins: deps.surfaceOrigins,
        email: deps.email,
        emailSender: deps.emailSender,
        emailTransports: deps.emailTransports,
        payment: deps.payment,
        storage: deps.storage,
        tenants: deps.tenants,
      },
    ));
  });

  app.get(API_PATHS.telemetryStore, async (c) => respond(deps.telemetryStore === undefined ? err(validation('Telemetry is unavailable')) : await getTelemetryStore(ctxOf(c), deps.telemetryStore)));
  app.post(API_PATHS.telemetryConnect, async (c) => {
    const parsed = telemetryStoreInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid telemetry connection')));
    return respond(deps.telemetryStore === undefined ? err(validation('Telemetry is unavailable')) : await connectTelemetryStore(ctxOf(c), parsed.data, deps.telemetryStore));
  });
  app.post(API_PATHS.telemetryProbe, async (c) => respond(deps.telemetryStore === undefined ? err(validation('Telemetry is unavailable')) : await probeTelemetryStore(ctxOf(c), deps.telemetryStore)));
  app.post(API_PATHS.telemetryDisconnect, async (c) => respond(deps.telemetryStore === undefined ? err(validation('Telemetry is unavailable')) : await disconnectTelemetryStore(ctxOf(c), deps.telemetryStore)));

  app.post(API_PATHS.storageProbe, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = storageProbeInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid storage probe payload', parsed.error.flatten())));
    return respond(await probeStorageConnection(
      ctxOf(c),
      parsed.data,
      {
        storage: deps.storage,
        corsOrigins: await probeCorsOrigins(c.req, deps),
      },
    ));
  });

  app.post(API_PATHS.storageConfigure, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = storageConfigureInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid storage configuration payload', parsed.error.flatten())));
    return respond(await configureStorageConnection(
      ctxOf(c),
      parsed.data,
      { ...deps, corsOrigins: await probeCorsOrigins(c.req, deps) },
    ));
  });

  app.post(API_PATHS.stripeTestSession, async (c) => {
    if (!(await probeCorsOrigins(c.req, deps)).includes(c.req.header('origin') ?? '')) return respond(err(forbidden()));
    const parsed = stripeTestSessionInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid test session payload')));
    const session = createStripeTestSession(ctxOf(c), deps);
    if (!session.ok) return respond(session);
    c.res = respond(ok({ enabled: parsed.data.enabled }));
    if (parsed.data.enabled) {
      setCookie(c, 'together_stripe_test', session.value, {
        httpOnly: true, secure: deps.secureCookies, sameSite: 'Strict', path: '/', maxAge: 3600,
      });
    } else {
      deleteCookie(c, 'together_stripe_test', { path: '/' });
      clearCheckoutTestMarker(c, deps);
    }
    return c.res;
  });

  app.post(API_PATHS.checkoutTestTokenMint, async (c) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isRequestHostOrigin(c, origin)) return respond(err(forbidden('Request origin is not allowed')));
    const parsed = checkoutTestTokenMintInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid test purchase payload')));
    return respond(await mintCheckoutTestToken(ctxOf(c), { ...parsed.data, studioHost: requestHost(c) }, deps));
  });

  app.post(API_PATHS.stripeTestRemove, async (c) => respond(await removeStripeTestMode(ctxOf(c), deps)));

  app.post(API_PATHS.stripeProbePermissions, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = stripeProbePermissionsInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid Stripe permission probe', parsed.error.flatten())));
    return respond(await probeStripePermissions(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.stripeConfigure, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = stripeConfigureInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid Stripe configuration', parsed.error.flatten())));
    return respond(await configureStripe(
      ctxOf(c),
      parsed.data,
      {
        appBaseUrl: deps.appBaseUrl,
        baseDomain: deps.baseDomain,
        singleTenantMode: deps.singleTenantMode,
        stripeElementsEnabled: deps.stripeElementsEnabled === true,
        payment: deps.payment,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        ids: deps.ids,
        clock: deps.clock,
        logger: deps.logger,
      },
    ));
  });

  app.post(API_PATHS.ifirmaTestConnection, async (c) =>
    respond(await testIfirmaConnection(ctxOf(c), deps)),
  );

  app.post(API_PATHS.ksefTestConnection, async (c) => {
    const body: unknown = c.req.raw.body === null ? {} : await readJson(c.req.raw);
    const parsed = ksefTestConnectionInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid KSeF connection test payload', parsed.error.flatten())));
    return respond(await testKsefConnection(
      ctxOf(c),
      { ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }) },
      parsed.data.mode,
    ));
  });

  app.get(API_PATHS.bunnyVideos, async (c) => {
    const parsed = bunnyVideosInputSchema.safeParse({
      search: c.req.query('search'),
      page: c.req.query('page') ?? 1,
    });
    if (!parsed.success) return respond(err(validation('Invalid video listing query', parsed.error.flatten())));
    const result = await listBunnyVideos(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ page: result.value }) : result);
  });

  app.post(API_PATHS.bunnyTestConnection, async (c) =>
    respond(await testBunnyConnection(ctxOf(c), deps)),
  );

  app.post(API_PATHS.products, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productsCreateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid product payload', parsed.error.flatten())));
    }
    const result = await createProduct(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ product: result.value }) : result);
  });

  app.post(API_PATHS.productsUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productsUpdateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid product update payload', parsed.error.flatten())));
    }
    const result = await updateProduct(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ product: result.value }) : result);
  });

  app.post(API_PATHS.productsDelete, async (c) => {
    const parsed = productDeleteInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid product deletion payload', parsed.error.flatten())));
    return respond(await deleteProductDraft(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.productsPublish, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productsPublishInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid publish payload', parsed.error.flatten())));
    }
    const result = await publishProduct(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ product: result.value }) : result);
  });

  app.post(API_PATHS.productsUnpublish, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productsUnpublishInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid unpublish payload', parsed.error.flatten())));
    }
    const result = await unpublishProduct(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ product: result.value }) : result);
  });

  app.post(API_PATHS.productsAccessItems, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productsAccessItemsInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid product access items payload', parsed.error.flatten())));
    }
    const result = await updateProductAccessItems(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ product: result.value }) : result);
  });

  app.get(API_PATHS.productsAccessIssues, async (c) => {
    const result = await listProductAccessIssues(ctxOf(c), deps);
    return respond(result.ok ? ok({ issues: result.value }) : result);
  });

  app.get(API_PATHS.productPrices, async (c) => {
    const result = await listProductPrices(ctxOf(c), c.req.param('productId'), deps);
    return respond(result.ok ? ok({ prices: result.value }) : result);
  });

  app.post(API_PATHS.productPricesCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productPriceCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid price payload', parsed.error.flatten())));
    const result = await createProductPrice(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ price: result.value }) : result);
  });

  app.get(API_PATHS.productStock, async (c) => {
    const result = await getProductStock(ctxOf(c), c.req.param('productId'), deps);
    return respond(result.ok ? ok({ stock: result.value }) : result);
  });

  app.post(API_PATHS.productStockEnable, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productStockEnableInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid stock tracking payload', parsed.error.flatten())));
    const result = await enableProductStock(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ stock: result.value }) : result);
  });

  app.post(API_PATHS.productStockAdjust, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productStockAdjustInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid stock adjustment payload', parsed.error.flatten())));
    const result = await adjustProductStock(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ stock: result.value }) : result);
  });

  app.post(API_PATHS.productStockThreshold, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productStockThresholdInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid low-stock threshold payload', parsed.error.flatten())));
    const result = await setProductStockThreshold(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ stock: result.value }) : result);
  });

  app.post(API_PATHS.productPriceDeactivate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = productPriceDeactivateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid price payload', parsed.error.flatten())));
    const result = await deactivateProductPrice(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ price: result.value }) : result);
  });

  app.get(API_PATHS.orders, async (c) => {
    const query = {
      ...(c.req.query('mode') === undefined ? {} : { mode: c.req.query('mode') }),
      ...(c.req.query('source') === undefined ? {} : { source: c.req.query('source') }),
      ...(c.req.query('sourceMatch') === undefined ? {} : { sourceMatch: c.req.query('sourceMatch') }),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('productId') === undefined ? {} : { productId: c.req.query('productId') }),
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('couponId') === undefined ? {} : { couponId: c.req.query('couponId') }),
      ...(c.req.query('fulfilmentStatus') === undefined ? {} : { fulfilmentStatus: c.req.query('fulfilmentStatus') }),
      ...(c.req.query('search') === undefined ? {} : { search: c.req.query('search') }),
      ...(c.req.query('invoice') === undefined ? {} : { invoice: c.req.query('invoice') }),
      ...(c.req.query('billing') === undefined ? {} : { billing: c.req.query('billing') }),
      ...(c.req.query('invoiceRequested') === undefined ? {} : { invoiceRequested: c.req.query('invoiceRequested') }),
      ...(c.req.query('sortBy') === undefined ? {} : { sortBy: c.req.query('sortBy') }),
      ...(c.req.query('sortDirection') === undefined ? {} : { sortDirection: c.req.query('sortDirection') }),
      ...(c.req.query('page') === undefined ? {} : { page: c.req.query('page') }),
      ...(c.req.query('pageSize') === undefined ? {} : { pageSize: c.req.query('pageSize') }),
    };
    const result = await listOrders(ctxOf(c), query, { orders: deps.orders, ...(deps.orderStaffRefunds === undefined ? {} : { staffRefunds: deps.orderStaffRefunds }) });
    return respond(result);
  });

  app.get(API_PATHS.ordersReconciliation, async (c) => {
    const query = {
      ...(c.req.query('minAgeMinutes') === undefined
        ? {}
        : { minAgeMinutes: c.req.query('minAgeMinutes') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    };
    const parsed = ordersReconciliationQuerySchema.safeParse(query);
    if (!parsed.success) {
      return respond(err(validation('Invalid order reconciliation query', parsed.error.flatten())));
    }
    return respond(
      await listPaidOrdersWithoutGrant(ctxOf(c), parsed.data, deps),
    );
  });

  app.get(API_PATHS.paymentEventRejections, async (c) => {
    const query = c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') };
    const parsed = paymentEventRejectionsQuerySchema.safeParse(query);
    if (!parsed.success) {
      return respond(err(validation('Invalid payment event rejection query', parsed.error.flatten())));
    }
    return respond(await listPaymentEventRejections(ctxOf(c), parsed.data, deps));
  });

  registerConsumerSalesRoutes(app, deps);

  app.get(API_PATHS.ordersExport, async (c) => {
    const query = {
      ...(c.req.query('source') === undefined ? {} : { source: c.req.query('source') }),
      ...(c.req.query('sourceMatch') === undefined ? {} : { sourceMatch: c.req.query('sourceMatch') }),
      format: c.req.query('format'),
      ...(c.req.query('status') === undefined ? {} : { status: c.req.query('status') }),
      ...(c.req.query('productId') === undefined ? {} : { productId: c.req.query('productId') }),
      ...(c.req.query('kind') === undefined ? {} : { kind: c.req.query('kind') }),
      ...(c.req.query('couponId') === undefined ? {} : { couponId: c.req.query('couponId') }),
      ...(c.req.query('fulfilmentStatus') === undefined ? {} : { fulfilmentStatus: c.req.query('fulfilmentStatus') }),
      ...(c.req.query('search') === undefined ? {} : { search: c.req.query('search') }),
      ...(c.req.query('invoice') === undefined ? {} : { invoice: c.req.query('invoice') }),
      ...(c.req.query('billing') === undefined ? {} : { billing: c.req.query('billing') }),
      ...(c.req.query('invoiceRequested') === undefined ? {} : { invoiceRequested: c.req.query('invoiceRequested') }),
      ...(c.req.query('sortBy') === undefined ? {} : { sortBy: c.req.query('sortBy') }),
      ...(c.req.query('sortDirection') === undefined ? {} : { sortDirection: c.req.query('sortDirection') }),
    };
    const parsed = ordersExportQuerySchema.safeParse(query);
    if (!parsed.success) return respond(err(validation('Invalid orders export query', parsed.error.flatten())));
    return respond(await exportOrders(ctxOf(c), parsed.data, { orders: deps.orders, ...(deps.orderStaffRefunds === undefined ? {} : { staffRefunds: deps.orderStaffRefunds }) }));
  });

  app.get(API_PATHS.order, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    return respond(
      await getOrder(
        ctxOf(c),
        c.req.param('orderId'),
        {
          orders: deps.orderDetails,
          invoices: deps.invoices,
          ...(deps.orderRefundJobs === undefined ? {} : { refundJobs: deps.orderRefundJobs }),
          ...(deps.orderStaffRefunds === undefined ? {} : { staffRefunds: deps.orderStaffRefunds }),
        },
      ),
    );
  });

  app.post(API_PATHS.orderBillingLookup, async (c) => {
    const result = await lookupOrderBilling(ctxOf(c), c.req.param('orderId'), deps);
    return respond(result, { cacheControl: 'no-store', headers: result.ok ? {} : retryAfterHeaders(result.error) });
  });

  app.post(API_PATHS.orderBillingCorrection, async (c) => {
    const parsed = orderBillingCorrectionInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid billing details', parsed.error.flatten())));
    return respond(await correctInvoiceBilling(ctxOf(c), c.req.param('orderId'), parsed.data, deps));
  });

  app.post(API_PATHS.invoiceIssue, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    const result = await requestInvoice(
      ctxOf(c),
      c.req.param('orderId'),
      {
        invoices: deps.invoices,
        invoicing: deps.invoicing,
        orderDetails: deps.orderDetails,
        tenants: deps.tenants,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        configSources: deps.configSources,
        ids: deps.ids,
        clock: deps.clock,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    if (result.ok && result.value.provider === 'ksef' && result.value.ksef?.state === 'queued' && deps.ksef !== undefined) {
      dispatchKsefInBackground(deps.ksef, deps.logger, 'invoice issue', deps.trackBackgroundWork);
    }
    return respond(result.ok ? ok({ invoice: result.value }) : result);
  });

  app.post(API_PATHS.invoiceSend, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    const result = await sendInvoice(
      ctxOf(c),
      c.req.param('orderId'),
      {
        invoices: deps.invoices,
        invoicing: deps.invoicing,
        orderDetails: deps.orderDetails,
        tenants: deps.tenants,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        configSources: deps.configSources,
        ids: deps.ids,
        clock: deps.clock,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    if (result.ok && result.value.provider === 'ksef' && result.value.ksef?.state === 'queued' && deps.ksef !== undefined) {
      dispatchKsefInBackground(deps.ksef, deps.logger, 'invoice send', deps.trackBackgroundWork);
    }
    return respond(result.ok ? ok({ invoice: result.value }) : result);
  });

  const privateInvoicePreviewResponse = (response: Response) => {
    response.headers.set('cache-control', 'private, no-store');
    return response;
  };

  const previewOrderId = z.string().min(1).max(255).refine((id) => !id.includes('\u0000'));
  const previewOrderNotFound = () => privateInvoicePreviewResponse(respond(err(notFound('Order was not found'))));

  app.get(API_PATHS.invoicePreview, async (c) => {
    const orderId = previewOrderId.safeParse(c.req.param('orderId'));
    if (!orderId.success) return previewOrderNotFound();
    if (deps.orderDetails === undefined) return privateInvoicePreviewResponse(respond(err(internal('Order details are unavailable'))));
    const result = await previewKsefInvoice(ctxOf(c), orderId.data, { ...deps, orderDetails: deps.orderDetails });
    return privateInvoicePreviewResponse(respond(result));
  });

  app.get(API_PATHS.invoicePreviewPdf, async (c) => {
    const orderId = previewOrderId.safeParse(c.req.param('orderId'));
    if (!orderId.success) return previewOrderNotFound();
    if (deps.orderDetails === undefined) return privateInvoicePreviewResponse(respond(err(internal('Order details are unavailable'))));
    const result = await downloadKsefInvoicePreview(ctxOf(c), orderId.data, { ...deps, orderDetails: deps.orderDetails });
    if (!result.ok) return privateInvoicePreviewResponse(respond(result));
    return privateInvoicePreviewResponse(new Response(Uint8Array.from(result.value.content).buffer, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${result.value.filename}"`,
      },
    }));
  });

  app.post(API_PATHS.invoiceRefresh, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    const result = await refreshInvoiceStatus(
      ctxOf(c),
      c.req.param('invoiceId'),
      {
        invoices: deps.invoices,
        invoicing: deps.invoicing,
        orderDetails: deps.orderDetails,
        tenants: deps.tenants,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        configSources: deps.configSources,
        ids: deps.ids,
        clock: deps.clock,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    return respond(result.ok ? ok({ invoice: result.value }) : result);
  });

  app.get(API_PATHS.invoiceDownload, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    const result = await downloadInvoice(
      ctxOf(c),
      c.req.param('invoiceId'),
      {
        invoices: deps.invoices,
        invoicing: deps.invoicing,
        orderDetails: deps.orderDetails,
        tenants: deps.tenants,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        configSources: deps.configSources,
        ids: deps.ids,
        clock: deps.clock,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    if (!result.ok) return respond(result);
    const content = Uint8Array.from(result.value.content);
    return new Response(content.buffer, {
      headers: {
        'content-type': result.value.contentType,
        'content-disposition': `attachment; filename="${result.value.filename}"`,
        'cache-control': 'private, no-store',
      },
    });
  });

  app.get(API_PATHS.invoiceUpoDownload, async (c) => {
    const result = await downloadInvoiceUpo(
      ctxOf(c),
      c.req.param('invoiceId'),
      {
        invoices: deps.invoices,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    if (!result.ok) return respond(result);
    const content = Uint8Array.from(result.value.content);
    return new Response(content.buffer, {
      headers: {
        'content-type': result.value.contentType,
        'content-disposition': `attachment; filename="${result.value.filename}"`,
        'cache-control': 'private, no-store',
      },
    });
  });

  app.get(API_PATHS.memberInvoiceDownload, async (c) => {
    if (deps.orderDetails === undefined) return respond(err(internal('Order details are unavailable')));
    const result = await downloadMemberInvoice(
      ctxOf(c),
      c.req.param('invoiceId'),
      {
        invoices: deps.invoices,
        invoicing: deps.invoicing,
        orderDetails: deps.orderDetails,
        tenants: deps.tenants,
        tenantSecrets: deps.tenantSecrets,
        secretCrypto: deps.secretCrypto,
        configSources: deps.configSources,
        ids: deps.ids,
        clock: deps.clock,
        ...(deps.ksef === undefined ? {} : { ksef: deps.ksef }),
      },
    );
    if (!result.ok) return respond(result);
    const content = Uint8Array.from(result.value.content);
    return new Response(content.buffer, {
      headers: {
        'content-type': result.value.contentType,
        'content-disposition': `attachment; filename="${result.value.filename}"`,
        'cache-control': 'private, no-store',
      },
    });
  });

  app.get(API_PATHS.salesSummary, async (c) => {
    const result = await getSalesSummary(ctxOf(c), deps);
    return respond(result.ok ? ok({ summary: result.value }) : result);
  });

  app.get(API_PATHS.couponStatsExport, async (c) => {
    if (deps.couponStats === undefined) return respond(err(internal('Coupon statistics are unavailable')));
    const parsed = couponStatsExportQuerySchema.safeParse({
      format: c.req.query('format'),
      ...(c.req.query('partnerLabel') === undefined
        ? {}
        : { partnerLabel: c.req.query('partnerLabel') }),
      ...(c.req.query('since') === undefined ? {} : { since: c.req.query('since') }),
      ...(c.req.query('through') === undefined ? {} : { through: c.req.query('through') }),
    });
    if (!parsed.success) return respond(err(validation('Invalid coupon export query', parsed.error.flatten())));
    return respond(
      await exportCouponStats(
        ctxOf(c),
        {
          format: parsed.data.format,
          ...(parsed.data.partnerLabel === undefined
            ? {}
            : { partnerLabel: parsed.data.partnerLabel }),
          ...(parsed.data.since === undefined ? {} : { since: parsed.data.since }),
          ...(parsed.data.through === undefined ? {} : { through: parsed.data.through }),
        },
        { stats: deps.couponStats, clock: deps.clock },
      ),
    );
  });

  app.post(API_PATHS.couponArchive, async (c) => {
    if (deps.coupons === undefined) return respond(err(internal('Coupon management is unavailable')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = couponArchiveRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid coupon archive payload', parsed.error.flatten())));
    return respond(
      await archiveCoupon(
        ctxOf(c),
        parsed.data,
        { coupons: deps.coupons, ids: deps.ids, clock: deps.clock },
      ),
    );
  });

  app.get(API_PATHS.couponOptions, async (c) => {
    if (deps.couponStats === undefined) return respond(err(internal('Coupon options are unavailable')));
    return respond(
      await listCouponOptions(
        ctxOf(c),
        { stats: deps.couponStats },
      ),
    );
  });

  app.get(API_PATHS.couponStats, async (c) => {
    if (deps.couponStats === undefined) return respond(err(internal('Coupon statistics are unavailable')));
    const parsed = couponStatsQuerySchema.safeParse({
      ...(c.req.query('partnerLabel') === undefined
        ? {}
        : { partnerLabel: c.req.query('partnerLabel') }),
      ...(c.req.query('cursorCreatedAt') === undefined
        ? {}
        : { cursorCreatedAt: c.req.query('cursorCreatedAt') }),
      ...(c.req.query('cursorId') === undefined ? {} : { cursorId: c.req.query('cursorId') }),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
      ...(c.req.query('since') === undefined ? {} : { since: c.req.query('since') }),
      ...(c.req.query('through') === undefined ? {} : { through: c.req.query('through') }),
    });
    if (!parsed.success) return respond(err(validation('Invalid coupon statistics query', parsed.error.flatten())));
    return respond(
      await listCouponStats(
        ctxOf(c),
        {
          ...(parsed.data.partnerLabel === undefined ? {} : { partnerLabel: parsed.data.partnerLabel }),
          ...(parsed.data.cursorCreatedAt === undefined || parsed.data.cursorId === undefined
            ? {}
            : { cursor: { createdAt: parsed.data.cursorCreatedAt, id: parsed.data.cursorId } }),
          ...(parsed.data.limit === undefined ? {} : { limit: parsed.data.limit }),
          ...(parsed.data.since === undefined ? {} : { since: parsed.data.since }),
          ...(parsed.data.through === undefined ? {} : { through: parsed.data.through }),
        },
        { stats: deps.couponStats, clock: deps.clock },
      ),
    );
  });

  app.post(API_PATHS.couponsCreate, async (c) => {
    if (deps.coupons === undefined) return respond(err(internal('Coupon management is unavailable')));
    const body: unknown = await readJson(c.req.raw);
    const parsed = couponCreateRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid coupon payload', parsed.error.flatten())));
    return respond(
      await createCoupon(
        ctxOf(c),
        parsed.data,
        { coupons: deps.coupons, ids: deps.ids, clock: deps.clock },
      ),
    );
  });

  app.get(API_PATHS.couponStatsDetail, async (c) => {
    if (deps.couponStats === undefined) return respond(err(internal('Coupon statistics are unavailable')));
    return respond(
      await getCouponStats(
        ctxOf(c),
        c.req.param('couponId'),
        { stats: deps.couponStats, clock: deps.clock },
      ),
    );
  });

  app.get(API_PATHS.courses, async (c) => {
    const parsed = coursesListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return respond(err(validation('Invalid course list query', parsed.error.flatten())));
    const result = await listCourses(ctxOf(c), deps, parsed.data);
    return respond(result.ok ? ok({ courses: result.value }) : result);
  });

  app.post(API_PATHS.courses, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = courseCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid course payload', parsed.error.flatten())));
    const result = await createCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ course: result.value }) : result);
  });

  app.post(API_PATHS.coursesArchive, async (c) => {
    const parsed = courseArchiveInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid course archive payload', parsed.error.flatten())));
    const result = await archiveCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ course: result.value }) : result);
  });

  app.post(API_PATHS.coursesRestore, async (c) => {
    const parsed = courseRestoreInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid course restore payload', parsed.error.flatten())));
    const result = await restoreCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ course: result.value }) : result);
  });

  app.post(API_PATHS.coursesUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = courseUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid course update payload', parsed.error.flatten())));
    const result = await updateCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ course: result.value }) : result);
  });

  app.post(API_PATHS.lessonEditionMark, async (c) => {
    const parsed = markLessonEditionInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid lesson edition', parsed.error.flatten())));
    const result = await markLessonEdition(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ edition: result.value }) : result);
  });

  app.post(API_PATHS.lessonEditionUnmark, async (c) => {
    const parsed = unmarkLessonEditionInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid lesson edition', parsed.error.flatten())));
    const result = await unmarkLessonEdition(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ removed: true }) : result);
  });

  app.get(API_PATHS.coursesHistoryVersion, async (c) => {
    const id = c.req.query('id');
    if (id === undefined) return respond(err(validation('Missing "id" query parameter')));
    const result = await getContentVersion(ctxOf(c), id, deps);
    return respond(result.ok ? ok(result.value) : result);
  });

  app.post(API_PATHS.coursesHistoryRestore, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = contentVersionRestoreInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid restore request', parsed.error.flatten())));
    const result = await restoreContentVersion(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ restored: result.value }) : result);
  });

  app.get(API_PATHS.coursesHistory, async (c) => {
    const query = {
      courseId: c.req.query('courseId'),
      lessonId: c.req.query('lessonId'),
      offset: c.req.query('offset'),
      ...(c.req.query('limit') === undefined ? {} : { limit: c.req.query('limit') }),
    };
    const result = await getContentHistory(ctxOf(c), query, deps);
    return respond(result.ok ? ok({ versions: result.value }) : result);
  });

  app.get(API_PATHS.modules, async (c) => {
    const result = await listModules(ctxOf(c), deps);
    return respond(result.ok ? ok({ modules: result.value }) : result);
  });

  app.post(API_PATHS.modulesCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = moduleCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid module payload', parsed.error.flatten())));
    const result = await createModule(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ module: result.value }) : result);
  });

  app.post(API_PATHS.modulesUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = moduleUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid module update payload', parsed.error.flatten())));
    const result = await updateModule(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ module: result.value }) : result);
  });

  app.post(API_PATHS.modulesAttach, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = moduleAttachInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid module attach payload', parsed.error.flatten())));
    const result = await attachModuleToCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ module: result.value }) : result);
  });

  app.post(API_PATHS.modulesDetach, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = moduleDetachInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid module detach payload', parsed.error.flatten())));
    const result = await detachModuleFromCourse(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ module: result.value }) : result);
  });

  app.get(API_PATHS.lessons, async (c) => {
    const result = await listLessons(ctxOf(c), deps);
    return respond(result.ok ? ok({ lessons: result.value }) : result);
  });

  app.post(API_PATHS.lessonsCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lessonCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid lesson payload', parsed.error.flatten())));
    const result = await createLesson(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ lesson: result.value }) : result);
  });

  app.post(API_PATHS.lessonsUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lessonUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid lesson update payload', parsed.error.flatten())));
    const result = await updateLesson(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ lesson: result.value }) : result);
  });

  app.get(API_PATHS.lessonReferences, async (c) => {
    const id = c.req.query('id');
    if (id === undefined) return respond(err(validation('Missing "id" query parameter')));
    const result = await listLessonReferences(ctxOf(c), { id }, deps);
    return respond(result.ok ? ok({ references: result.value }) : result);
  });

  app.delete(API_PATHS.lessonsDelete, async (c) => {
    const result = await deleteLesson(ctxOf(c), { id: c.req.param('lessonId') }, deps);
    return respond(result.ok ? ok({ references: result.value }) : result);
  });

  app.get(API_PATHS.lessonAttachments, async (c) => {
    const result = await listLessonAttachments(
      ctxOf(c),
      c.req.param('lessonId'),
      deps,
    );
    return respond(result.ok
      ? ok({ attachments: result.value.map(lessonAttachmentView) })
      : result);
  });

  app.post(API_PATHS.lessonAttachmentUpload, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lessonAttachmentUploadRequestSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid attachment payload', parsed.error.flatten())));
    const result = await beginLessonAttachmentUpload(
      ctxOf(c),
      c.req.param('lessonId'),
      parsed.data,
      deps,
    );
    return respond(result.ok
      ? ok({
          attachment: lessonAttachmentMetadata(result.value.attachment),
          upload: {
            url: result.value.uploadUrl,
            headers: { 'content-type': result.value.attachment.contentType },
            expiresAt: result.value.expiresAt,
          },
        })
      : result);
  });

  app.post(API_PATHS.lessonAttachmentComplete, async (c) => {
    const result = await completeLessonAttachmentUpload(
      ctxOf(c),
      c.req.param('lessonId'),
      c.req.param('attachmentId'),
      deps,
    );
    return respond(result.ok ? ok({ attachment: lessonAttachmentView(result.value) }) : result);
  });

  app.delete(API_PATHS.lessonAttachmentDelete, async (c) => {
    return respond(await deleteLessonAttachment(
      ctxOf(c),
      c.req.param('lessonId'),
      c.req.param('attachmentId'),
      deps,
    ));
  });

  app.get(API_PATHS.studentCourses, async (c) => {
    const result = await listMyCourses(ctxOf(c), deps);
    return respond(result.ok ? ok({ courses: result.value }) : result);
  });

  app.get(API_PATHS.studentCourseStructure, async (c) => {
    const result = await getCourseStructureWithAccess(
      ctxOf(c),
      c.req.param('courseId'),
      deps,
    );
    return respond(result.ok ? ok({ structure: result.value }) : result);
  });

  app.get(API_PATHS.studentLessonAttachments, async (c) => {
    const result = await listMemberLessonAttachments(
      ctxOf(c),
      c.req.param('lessonId'),
      deps,
    );
    return respond(result.ok
      ? ok({ attachments: result.value.map(lessonAttachmentView) })
      : result);
  });

  app.get(API_PATHS.studentLessonAttachmentDownload, async (c) => {
    const result = await getLessonAttachmentDownload(
      ctxOf(c),
      c.req.param('lessonId'),
      c.req.param('attachmentId'),
      deps,
    );
    if (!result.ok) return respond(result);
    c.header('Cache-Control', 'no-store');
    return c.redirect(result.value, 302);
  });

  app.get(API_PATHS.studentLessonPlayback, async (c) => {
    const result = await getLessonPlayback(
      ctxOf(c),
      c.req.param('lessonId'),
      deps,
      c.req.query('edition'),
    );
    if (!result.ok) return respond(result);
    c.header('Cache-Control', 'no-store');
    return respond(ok(studentLessonPlaybackOutputSchema.parse(result.value)));
  });

  app.post(API_PATHS.studentLessonComplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lessonCompleteInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid lesson completion payload', parsed.error.flatten())));
    const result = await markLessonCompleted(ctxOf(c), parsed.data.lessonId, deps, parsed.data.courseId);
    return respond(result.ok ? ok({ progress: toProgressView(result.value) }) : result);
  });

  app.post(API_PATHS.studentLessonUncomplete, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lessonUncompleteInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid lesson un-completion payload', parsed.error.flatten())));
    const result = await unmarkLessonCompleted(ctxOf(c), parsed.data.lessonId, deps, parsed.data.courseId);
    return respond(result.ok ? ok({ progress: toProgressView(result.value) }) : result);
  });

  app.post(API_PATHS.studentLastViewed, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = lastViewedInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid last-viewed payload', parsed.error.flatten())));
    const result = await updateLastViewed(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ progress: toProgressView(result.value) }) : result);
  });

  app.get(API_PATHS.studentLessonNext, async (c) => {
    const lessonId = c.req.query('lessonId');
    if (lessonId === undefined) return respond(err(validation('Missing "lessonId" query parameter')));
    const result = await getNextLesson(ctxOf(c), lessonId, deps);
    return respond(result.ok ? ok({ next: result.value }) : result);
  });

  app.get(API_PATHS.studentProgress, async (c) => {
    const courseId = c.req.query('courseId');
    if (courseId === undefined) return respond(err(validation('Missing "courseId" query parameter')));
    const result = await getProgress(ctxOf(c), courseId, deps);
    return respond(result.ok ? ok({ progress: result.value }) : result);
  });

  app.post(API_PATHS.postsCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid post payload', parsed.error.flatten())));
    const result = await createPost(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ post: result.value }) : result);
  });

  app.post(API_PATHS.supportMessage, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = supportMessageInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid support message', parsed.error.flatten())));
    }
    const ctx = ctxOf(c);
    const sent = await sendSupportMessage(ctx, parsed.data, deps);
    return respond(sent.ok ? sent : err(plainInternalError(sent.error, deps.logger, `[support-message] tenant=${ctx.identity.tenantId ?? 'none'}`)));
  });

  if (deps.platformReset !== undefined) {
    const platformReset = deps.platformReset;
    app.post(API_PATHS.platformDataReset, async (c) => {
      const body: unknown = await readJson(c.req.raw);
      const parsed = platformDataResetInputSchema.safeParse(body);
      if (!parsed.success) {
        return respond(err(validation('Invalid data reset payload', parsed.error.flatten())));
      }
      const identity = c.get('identity');
      const owner = isPlatformOwner(identity.email, platformReset.ownerEmails);
      return respond(await resetPlatformData(
        { identity, capabilities: owner ? capabilitiesForPrincipal('platform-owner') : [] },
        parsed.data,
        {
          dataReset: platformReset.dataReset,
          platformAudit: platformReset.audit,
          environment: platformReset.environment,
          production: deps.deploymentIdentity.production,
          databaseFingerprint: deps.deploymentIdentity.databaseFingerprint,
          productionDatabaseFingerprint: platformReset.productionDatabaseFingerprint,
          ids: deps.ids,
          clock: deps.clock,
        },
      ));
    });
  }

  app.post(API_PATHS.postsPin, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postPinInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid post pin payload', parsed.error.flatten())));
    }
    const result = await setPostPinned(ctxOf(c), parsed.data, deps);
    return respond(
      result.ok
        ? ok({ post: toRenderedPublicPost(result.value, c.get('identity').userId) })
        : result,
    );
  });

  app.post(API_PATHS.postsReport, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postReportInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid report payload', parsed.error.flatten())));
    const result = await reportPost(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ report: result.value }) : result);
  });

  app.get(API_PATHS.reports, async (c) => {
    const parsed = reportsListInputSchema.safeParse({
      status: c.req.query('status'),
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
    });
    if (!parsed.success) return respond(err(validation('Invalid reports query', parsed.error.flatten())));
    const result = await listReports(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok(result.value) : result);
  });

  app.post(API_PATHS.reportResolve, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = reportResolveInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid report resolution', parsed.error.flatten())));
    const result = await resolveReport(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ report: result.value }) : result);
  });

  app.get(API_PATHS.dmReports, async (c) => {
    const parsed = dmReportsListInputSchema.safeParse({
      status: c.req.query('status'),
      cursor: c.req.query('cursor'),
      limit: c.req.query('limit') === undefined ? undefined : Number(c.req.query('limit')),
    });
    if (!parsed.success) return respond(err(validation('Invalid reports query', parsed.error.flatten())));
    const result = await listDmReports({ identity: c.get('identity') }, parsed.data, deps);
    return respond(result.ok ? ok(result.value) : result);
  });

  app.post(API_PATHS.dmReportResolve, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = dmReportResolveInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid report resolution', parsed.error.flatten())));
    const result = await resolveDmReport({ identity: c.get('identity') }, parsed.data, deps);
    return respond(result.ok ? ok({ report: result.value }) : result);
  });

  app.post(API_PATHS.postsUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid post update payload', parsed.error.flatten())));
    const result = await editPost(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ post: result.value }) : result);
  });

  app.delete(API_PATHS.postsPurge, async (c) => {
    const result = await purgePost(ctxOf(c), { id: c.req.param('postId') }, deps);
    return respond(result);
  });

  app.delete(API_PATHS.postsDelete, async (c) => {
    const parsed = postDeleteInputSchema.safeParse({ id: c.req.param('postId') });
    if (!parsed.success) return respond(err(validation('Invalid post id', parsed.error.flatten())));
    const result = await deletePost(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ post: result.value }) : result);
  });

  app.get(API_PATHS.discussion, async (c) => {
    const parsed = discussionGetInputSchema.safeParse({
      contextKind: c.req.query('contextKind'),
      contextId: c.req.query('contextId'),
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid discussion query', parsed.error.flatten())));
    const result = await listDiscussion(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ discussion: result.value }) : result);
  });

  app.get(API_PATHS.discussionThread, async (c) => {
    const parsed = discussionThreadGetInputSchema.safeParse({
      contextKind: c.req.query('contextKind'),
      contextId: c.req.query('contextId'),
      postId: c.req.param('postId'),
    });
    if (!parsed.success) return respond(err(validation('Invalid thread query', parsed.error.flatten())));
    const result = await getThread(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ discussion: result.value }) : result);
  });

  app.post(API_PATHS.threadSubscribe, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const result = await subscribeThread(ctxOf(c), body, deps);
    return respond(result);
  });

  app.post(API_PATHS.threadMute, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const result = await muteThread(ctxOf(c), body, deps);
    return respond(result);
  });

  app.get(API_PATHS.postsSearch, async (c) => {
    const parsed = postsSearchInputSchema.safeParse({
      query: c.req.query('query'),
      lessonIds: c.req.queries('lessonId'),
      spaceIds: c.req.queries('spaceId'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid post search query', parsed.error.flatten())));
    const result = await searchPosts(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ hits: result.value }) : result);
  });

  app.post(API_PATHS.postsReact, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postReactInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid reaction payload', parsed.error.flatten())));
    return respond(await reactToPost(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.postsUnreact, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = postReactInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid reaction payload', parsed.error.flatten())));
    return respond(await unreactToPost(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.spaces, async (c) => {
    const result = await listSpacesForMember(ctxOf(c), deps);
    return respond(result.ok ? ok({ spaces: result.value }) : result);
  });

  app.get(API_PATHS.spacesStaff, async (c) => {
    const result = await listSpacesForStaff(ctxOf(c), deps);
    return respond(result.ok ? ok({ spaces: result.value }) : result);
  });

  app.post(API_PATHS.spacesArchive, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = spaceArchiveInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid space archive payload', parsed.error.flatten())));
    const result = await setSpaceArchived(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ space: result.value }) : result);
  });

  app.post(API_PATHS.spaces, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = spaceCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid space payload', parsed.error.flatten())));
    const result = await createSpace(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ space: result.value }) : result);
  });

  app.post(API_PATHS.spacesUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = spaceUpdateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid space update payload', parsed.error.flatten())));
    const result = await updateSpace(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ space: result.value }) : result);
  });

  app.delete(API_PATHS.spacesDelete, async (c) => {
    const parsed = spaceDeleteInputSchema.safeParse({ id: c.req.param('spaceId') });
    if (!parsed.success) return respond(err(validation('Invalid space id', parsed.error.flatten())));
    return respond(await deleteSpace(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.spaceFeed, async (c) => {
    const parsed = spaceFeedGetInputSchema.safeParse({
      spaceId: c.req.param('spaceId'),
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid space feed query', parsed.error.flatten())));
    const result = await getSpaceFeed(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ feed: result.value }) : result);
  });

  app.post(API_PATHS.spaceFollow, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = spaceFollowInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid space follow payload', parsed.error.flatten())));
    return respond(await followSpace(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.spaceUnfollow, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = spaceFollowInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid space follow payload', parsed.error.flatten())));
    return respond(await unfollowSpace(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.spaceSeen, async (c) => {
    const parsed = spaceSeenInputSchema.safeParse({ spaceId: c.req.param('spaceId') });
    if (!parsed.success) return respond(err(validation('Invalid space id', parsed.error.flatten())));
    return respond(await markSpaceSeen(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.eventsBySpace, async (c) => {
    const parsed = eventsBySpaceInputSchema.safeParse({
      spaceId: c.req.param('spaceId'),
      ...(c.req.query('scope') === undefined ? {} : { scope: c.req.query('scope') }),
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid events query', parsed.error.flatten())));
    return respond(await listSpaceEvents(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.memberUpcomingEvents, async (c) => {
    const parsed = memberUpcomingEventsInputSchema.safeParse(
      c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) },
    );
    if (!parsed.success) {
      return respond(err(validation('Invalid upcoming events query', parsed.error.flatten())));
    }
    return respond(await listUpcomingEvents(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.eventsCreate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = eventCreateInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid event payload', parsed.error.flatten())));
    const result = await createEvent(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ event: result.value }) : result);
  });

  app.post(API_PATHS.eventsUpdate, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = eventUpdateInputSchema.safeParse(body);
    if (!parsed.success) {
      return respond(err(validation('Invalid event update payload', parsed.error.flatten())));
    }
    const result = await updateEvent(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ event: result.value }) : result);
  });

  app.post(API_PATHS.eventRsvp, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = eventRsvpInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid rsvp payload', parsed.error.flatten())));
    const result = await rsvpEvent(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ event: result.value }) : result);
  });

  app.get(API_PATHS.eventIcs, async (c) => {
    const parsed = eventRefInputSchema.safeParse({ eventId: c.req.param('eventId') });
    if (!parsed.success) return respond(err(validation('Invalid event id', parsed.error.flatten())));
    return respond(await getEventIcs(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.eventGet, async (c) => {
    const parsed = eventRefInputSchema.safeParse({ eventId: c.req.param('eventId') });
    if (!parsed.success) return respond(err(validation('Invalid event id', parsed.error.flatten())));
    const result = await getEvent(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ event: result.value }) : result);
  });

  app.delete(API_PATHS.eventGet, async (c) => {
    const parsed = eventRefInputSchema.safeParse({ eventId: c.req.param('eventId') });
    if (!parsed.success) return respond(err(validation('Invalid event id', parsed.error.flatten())));
    return respond(await deleteEvent(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.notifications, async (c) => {
    const parsed = notificationsListInputSchema.safeParse({
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
      ...(c.req.query('unread') === undefined ? {} : { unread: c.req.query('unread') === 'true' }),
    });
    if (!parsed.success) return respond(err(validation('Invalid notifications query', parsed.error.flatten())));
    return respond(await listNotifications(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.notificationRead, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = notificationReadInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid notification payload', parsed.error.flatten())));
    const result = await markNotificationRead(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ notification: result.value }) : result);
  });

  app.post(API_PATHS.notificationsReadAll, async (c) =>
    respond(await markAllNotificationsRead(ctxOf(c), deps)),
  );

  app.get(API_PATHS.notificationsUnread, async (c) =>
    respond(await unreadNotificationCount(ctxOf(c), deps)),
  );

  app.get(API_PATHS.messagesList, async (c) => {
    const parsed = messagesListInputSchema.safeParse({
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid conversations query', parsed.error.flatten())));
    return respond(await listDmConversations(ctxOf(c), parsed.data, deps));
  });

  app.get(API_PATHS.messagesUnread, async (c) =>
    respond(await dmUnreadCount(ctxOf(c), deps)),
  );

  app.post(API_PATHS.messagesStart, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = messagesStartInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid conversation payload', parsed.error.flatten())));
    const result = await startDmConversation(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ conversation: result.value }) : result);
  });

  app.post(API_PATHS.messagesSend, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = messagesSendInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid message payload', parsed.error.flatten())));
    const ctx = ctxOf(c);
    const result = await sendDmMessage(ctx, parsed.data, deps);
    return respond(result.ok ? ok({ message: result.value }) : err(plainInternalError(result.error, deps.logger, `[dm-message] tenant=${ctx.identity.tenantId ?? 'none'}`)));
  });

  app.post(API_PATHS.messagesRead, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = messagesReadInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid conversation payload', parsed.error.flatten())));
    return respond(await markDmConversationRead(ctxOf(c), parsed.data, deps));
  });

  app.post(API_PATHS.messagesBlock, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = messagesBlockInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid conversation payload', parsed.error.flatten())));
    const result = await blockDmParticipant({ identity: c.get('identity') }, parsed.data, deps);
    return respond(result.ok ? ok({ conversation: result.value }) : result);
  });

  app.post(API_PATHS.messagesUnblock, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = messagesBlockInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid conversation payload', parsed.error.flatten())));
    const result = await unblockDmParticipant({ identity: c.get('identity') }, parsed.data, deps);
    return respond(result.ok ? ok({ conversation: result.value }) : result);
  });

  app.post(API_PATHS.messagesReport, async (c) => {
    const body: unknown = await readJson(c.req.raw);
    const parsed = dmReportInputSchema.safeParse(body);
    if (!parsed.success) return respond(err(validation('Invalid report payload', parsed.error.flatten())));
    const result = await reportDmConversation({ identity: c.get('identity') }, parsed.data, deps);
    return respond(result.ok ? ok({ report: result.value }) : result);
  });

  app.get(API_PATHS.messagesThread, async (c) => {
    const parsed = messagesThreadInputSchema.safeParse({
      conversationId: c.req.param('conversationId'),
      cursor: c.req.query('cursor'),
      ...(c.req.query('limit') === undefined ? {} : { limit: Number(c.req.query('limit')) }),
    });
    if (!parsed.success) return respond(err(validation('Invalid conversation query', parsed.error.flatten())));
    const ctx = ctxOf(c);
    const conversation = await getDmConversation(ctx, parsed.data, deps);
    if (!conversation.ok) return respond(conversation);
    const messages = await listDmMessages(ctx, parsed.data, deps);
    return respond(
      messages.ok
        ? ok({
            conversation: conversation.value,
            messages: messages.value.messages,
            nextCursor: messages.value.nextCursor,
          })
        : messages,
    );
  });

  app.get(API_PATHS.notificationsStream, (c) => {
    const identity = c.get('identity');
    const tenant = authorizeTenant(ctxOf(c), 'notification:read');
    if (!tenant.ok) return respond(tenant);
    const since = parseLastEventId(c.req.header('last-event-id'));
    const impersonation = c.get('impersonation');
    const excludeDms = impersonation !== undefined;
    const remainingViewMs = impersonation === undefined
      ? null
      : Date.parse(impersonation.expiresAt) - Date.parse(deps.clock.nowIso());
    const stream = createNotificationEventStream({
      tenantId: tenant.value,
      recipientUserId: identity.userId,
      bus: deps.realtimeBus,
      excludeDms,
      ...(remainingViewMs === null
        ? {}
        : { lifetimeMs: Math.max(0, Math.min(SSE_LIFETIME_MS, remainingViewMs)) }),
      unreadCount: () =>
        deps.notifications.unreadCount(tenant.value, identity.userId, { excludeDms }),
      ...(since === null
        ? {}
        : {
            replay: () =>
              replayRealtimeEvents({
                tenantId: tenant.value,
                recipientUserId: identity.userId,
                since,
                excludeDms,
                notifications: deps.notifications,
                dmConversations: deps.dmConversations,
              }),
          }),
    });
    return new Response(stream, { headers: SSE_HEADERS });
  });

};
