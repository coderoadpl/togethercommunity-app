import { OAUTH2_ISSUER_PATH } from '#core/contract/oauth2.js';
import type { SubscriptionCancellationCredentials, SubscriptionCancellationRepository } from '#core/server/subscription-cancellation-ports.js';
import { createSubscriptionCancellationRepository } from '#adapters/db/subscription-cancellations.js';
import { createSubscriptionCancellationCredentials } from '#adapters/crypto/subscription-cancellation-credentials.js';
import { createOAuth2Repository, removeCopiedSignInState } from '#adapters/db/oauth2.js';
import { createPurchaseSmokeRepository } from '#adapters/db/purchase-smoke.js';
import { createPurchaseSmokeTransaction } from '#adapters/db/purchase-smoke-transaction.js';
import type { PurchaseSmokeRepository, PurchaseSmokeTransaction } from '#core/server/purchase-smoke-ports.js';
import { ensureTransactionalSesConfiguration } from '#core/server/usecases/transactional-ses-configuration.js';
import { createMetaCapiRepository } from '#adapters/db/meta-capi.js';
import { createMetaCapiGateway } from '#adapters/marketing/meta-capi.js';
import type { MetaCapiDispatchDeps } from '#core/server/usecases/meta-capi.js';
import { createTenantTeamRepository } from '#adapters/db/repositories.js';
import { createStudioReachabilityRepository, createSurfaceAssignmentRepository } from '#adapters/db/surface-assignment-repository.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from '#adapters/db/change-proposal-people.js';
import {
  createOrganizationAuditRepository,
  createOrganizationMemberRepository,
  createEffectiveTenantConfigReader,
  createOrganizationRepository,
  createOrganizationSecretRepository,
  createOrganizationWorkspaceRepository,
  createTenantConfigSourceRepository,
} from '#adapters/db/organizations.js';
import { createPaymentSourceReader } from '#adapters/db/payment-source.js';
import { createOrganizationStripeRepository } from '#adapters/db/organization-stripe.js';
import { createOrganizationStripeWebhookReader } from '#adapters/db/organization-stripe-webhook.js';
import { createWorkspaceEmailSourceRepository } from '#adapters/db/workspace-email-source.js';
import { createWorkspacePaymentSourceRepository } from '#adapters/db/workspace-payment-source.js';
import { createWorkspaceInvoicingSourceRepository } from '#adapters/db/workspace-invoicing-source.js';
import { createWorkspaceShippingSourceRepository } from '#adapters/db/workspace-shipping-source.js';
import { createWorkspaceFurgonetkaSourceRepository } from '#adapters/db/workspace-furgonetka-source.js';
import { createWorkspaceStorageSourceRepository } from '#adapters/db/workspace-storage-source.js';
import { createOrganizationStorageRepository } from '#adapters/db/organization-storage.js';
import {
  createEffectiveKsefCredentialResolver,
  type OrganizationAuditRepository,
  type OrganizationMemberRepository,
  type OrganizationRepository,
  type OrganizationSecretRepository,
  type OrganizationStripeRepository,
  type OrganizationStripeWebhookReader,
  type OrganizationWorkspaceRepository,
  type WorkspaceEmailSourceRepository,
  type WorkspacePaymentSourceRepository,
  type WorkspaceInvoicingSourceRepository,
  type WorkspaceShippingSourceRepository,
  type WorkspaceFurgonetkaSourceRepository,
  type WorkspaceStorageSourceRepository,
  type OrganizationStorageRepository,
  type PaymentSourceReader,
  type TenantConfigSourceRepository,
  type WorkspaceTenantSecretResolver,
} from '#core/server/index.js';
import type { TenantTeamRepository } from '#core/server/index.js';
import type { SurfaceAssignmentRepository, SurfaceOriginDeps } from '#core/server/index.js';
import { createProductDraftRepository } from '#adapters/db/product-drafts.js';
import { createConsumerSalesRepository } from '#adapters/db/consumer-sales.js';
import type { ConsumerSalesRepository } from '#core/server/index.js';
import { renderQrPng } from '#adapters/qr/png.js';
import { createOrderVerificationRepository } from '#adapters/db/order-verification.js';
import { createOrderDeliveryRepository } from '#adapters/db/order-delivery.js';
import { createOrderFulfilmentRepository, createOrderPersonalizationRepository } from '#adapters/db/order-fulfilment.js';
import { createOrderChangeRepository } from '#adapters/db/order-changes.js';
import { createFurgonetkaTrackingRepository } from '#adapters/db/furgonetka-tracking.js';
import { createShipmentTrackingRepository } from '#adapters/db/shipment-tracking.js';
import type { FurgonetkaWebhookDeps } from '#core/server/usecases/furgonetka-webhook.js';
import type { ShipxOrderDeps, ShipxWebhookDeps } from '#core/server/usecases/shipx.js';
import { createShipxWebhookSecurity } from '#adapters/crypto/shipx-webhook.js';
import { createFurgonetkaShipmentRepository } from '#adapters/db/furgonetka-shipments.js';
import { createFurgonetkaQuoteSigner } from '#adapters/crypto/furgonetka-quotes.js';
import type { FurgonetkaPurchaseDeps } from '#core/server/usecases/furgonetka-purchase.js';
import { shipOrderFromCarrier } from '#core/server/usecases/order-fulfilment.js';
import { createFurgonetkaSettingsStore, createOrganizationFurgonetkaSettingsStore, sanitizeFurgonetkaConnections } from '#adapters/db/furgonetka-settings.js';
import { createFakeFurgonetkaProvider } from '#adapters/furgonetka/fake.js';
import { createFurgonetkaHttpProvider } from '#adapters/furgonetka/http.js';
import type { FurgonetkaCheckoutDirectory } from '#core/server/furgonetka-ports.js';
import { createFurgonetkaCheckoutDirectory, type FurgonetkaSettingsDeps } from '#core/server/usecases/furgonetka-settings.js';

import { createShipxSenderStore } from '#adapters/db/shipx-sender.js';
import { createShipxSettingsRepository, createShipxShipmentRepository } from '#adapters/db/shipx.js';
import { createFakePickupPointDirectory, createFakeShipxClient } from '#adapters/shipx/fake.js';
import { createShipxHttpClient } from '#adapters/shipx/http.js';
import { createInpostPointsDirectory } from '#adapters/shipx/points.js';
import { createFakeVatRegister } from '#adapters/invoicing/vat-register-fake.js';
import { createFakeVies, createVies } from '#adapters/invoicing/vies.js';
import { createFakeNbpInvoiceRates, createNbpInvoiceRates } from '#adapters/currency-rates/nbp-invoice-rate.js';
import { createOrderVatDecisionRepository } from '#adapters/db/order-vat-decisions.js';
import { createStripePaymentCountryReader } from '#adapters/payment/stripe-payment-country.js';
import { createVatRegister } from '#adapters/invoicing/vat-register.js';
import { createBuyerConversationRepository } from '#adapters/db/buyer-conversations.js';
import { createBuyerTimelineRepository } from '#adapters/db/buyer-timeline.js';
import type { BuyerConversationRepository, BuyerTimelineRepository, OrderChangeFeedDeps, OrderDeliveryRepository, OrderFulfilmentRepository, OrderPersonalizationRepository, OrderVerificationRepository, PickupPointDirectory, ShipxClients, ShipxSenderStore, ShipxSettingsRepository, ShipxShipmentRepository, ShipmentTrackingRepository } from '#core/server/index.js';
import { createCheckoutSnapshotRepository } from '#adapters/db/checkout-snapshots.js';
import { createCheckoutInlineAttemptRepository } from '#adapters/db/checkout-inline-attempts.js';
import { createStockRepository } from '#adapters/db/stock.js';
import { releaseExpiredStockReservations, sweepKeyDownloadFiles, sweepQuarantinedImages, withPickupPointLookupBudget, type StagingSweepOutcome, type StockRepository } from '#core/server/index.js';
import { createSalesLinkRepository } from '#adapters/db/sales-links.js';
import type { SalesLinkDeps, SalesLinkRepository, CheckoutSnapshotRepository, CheckoutInlineAttemptRepository } from '#core/server/index.js';
import { createSurveyRepository } from '#adapters/db/surveys.js';
import type { SurveyDeps } from '#core/server/index.js';
import { createLessonEditionRepository, createLessonEditionTransaction } from '#adapters/db/lesson-editions.js';
import { createCourseWriteTransaction } from '#adapters/db/course-writes.js';
import { createTelemetrySettingsRepository, createTelemetryOutbox, createTelemetryTenantDirectory } from '#adapters/db/telemetry-outbox.js';
import { createMongoTelemetryFactory } from '#adapters/telemetry/mongodb/store.js';
import { drainTelemetry } from '#core/server/telemetry/drain.js';
import type { TelemetryTenantDirectory } from '#core/server/telemetry/ports.js';
import type { TelemetryStoreDeps } from '#core/server/usecases/telemetry-store.js';
import { createTelemetryEgressProbe } from './telemetry-egress.js';
import { selectInternalRoutesProxyHeader } from './internal-route-source.js';
import { createTrustedOrigins } from './trusted-origins.js';
import { storefrontDocumentRenderer } from './storefront-documents.js';
import type { StorefrontDocumentRenderer } from './surface-document-guard.js';
import type { BuiltinStorefrontSwitch } from '#core/domain/surface-path.js';
import { createDownloadCopyRepository, createDownloadCopyOrderReader } from '#adapters/db/download-copies.js';
import { createDownloadCopyCrypto } from '#adapters/crypto/download-copy.js';
import { createPersonalisationSlots } from '#adapters/personalisation/slots.js';
import { createDownloadPersonaliser } from '#adapters/personalisation/index.js';
import type { DownloadCopyRepository, DownloadCopyOrderReader, DownloadCopyCrypto, DownloadPersonaliser, PersonalisationSlots } from '#core/server/index.js';
import { createSubscriptionAdoptionTransaction } from '#adapters/db/subscription-adoption.js';
import type { SubscriptionAdoptionTransaction } from '#core/server/index.js';
import type { ChangeProposalBoundOptions } from '#adapters/db/change-proposal-bounds.js';
import {
  createChangeProposalEventRepository,
  createChangeProposalRepository,
  createChangeProposalTargetLabelReader,
} from '#adapters/db/change-proposals.js';
import { createChangeProposalGroupRepository } from '#adapters/db/change-proposal-groups.js';
import { createQuarantinedImageRepository } from '#adapters/db/change-proposal-images.js';
import { createKeyDownloadAttachRepository, createKeyDownloadFileRepository } from '#adapters/db/key-download-files.js';
import { createShopCouponCatalogReader } from '#adapters/db/shop-coupon-catalog.js';
import { createShopCourseCatalogReader } from '#adapters/db/shop-course-catalog.js';
import { createChangeProposalTransaction } from '#adapters/db/change-proposal-transaction.js';
import type {
  ChangeProposalEventRepository,
  ChangeProposalGroupRepository,
  ChangeProposalRepository,
  ChangeProposalTargetLabelReader,
  ChangeProposalTransaction,
  ChangeProposalOwnerNotifier,
  ChangeProposalPeopleReader,
  KeyDownloadAttachRepository,
  KeyDownloadFileRepository,
  QuarantinedImageRepository,
  ShopCouponCatalogReader,
  ShopCourseCatalogReader,
} from '#core/server/index.js';
import { createMarketingSignupFormRepository, createMarketingSignupTransaction } from '#adapters/db/marketing-signup-forms.js';
import type { MarketingSignupDeps, MarketingSignupTransaction } from '#core/server/index.js';
import { createMarketingContactAudienceRepository } from '#adapters/db/marketing-contact-audience.js';
import { createMarketingContactCampaignTransaction } from '#adapters/db/marketing-contact-campaign-transactions.js';
import type { MarketingContactAudienceDeps } from '#core/server/index.js';
import { createMarketingDeliveryRepos, createMarketingDeliveryTransaction } from '#adapters/db/marketing-delivery-transactions.js';
import { createMarketingWaiter } from '#adapters/scheduler/marketing-waiter.js';
import { createMarketingTickFailures, processMarketingSnsInbox, type MarketingTenantError } from '#core/server/index.js';
import { dispatchMarketingOutbox, uncertainCutoff, type MarketingDispatchPolicy } from '#core/server/index.js';
import type { MarketingDeliveryTransaction, MarketingOutboxRepository, MarketingSnsInboxRepository, MarketingWaiter } from '#core/server/index.js';
import { createHtmlToText } from '#adapters/email/html-to-text.js';
import type { HtmlToText } from '#core/server/index.js';
import { createMarketingImportTransaction, createMarketingImportTransactionRepos } from '#adapters/db/marketing-contact-transactions.js';
import { createMarketingDirectoryJobs } from '#adapters/db/marketing-contact-import-repository.js';
import type { MarketingContactDeps, MarketingDirectoryJobs } from '#core/server/index.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { createAutoInvoiceJobRepository } from '#adapters/db/auto-invoice-jobs.js';
import { createFreeCheckoutFulfilmentRepository } from '#adapters/db/free-checkout-fulfilments.js';
import { createOrderRefundJobRepository } from '#adapters/db/order-refund-jobs.js';
import { createPaymentEventRejectionRepository } from '#adapters/db/payment-event-rejections.js';
import { createStaffListLayoutRepository } from '#adapters/db/staff-list-layouts.js';
import { createPushDeviceRepository } from '#adapters/db/push-devices.js';
import { createApnsSender, type ApnsCredentials } from '#adapters/notifications/apns.js';
import { notifyStaffOfPaidOrder, type PushDeviceRepository, type PushSenderPort } from '#core/server/index.js';
import { createRefundJobQueue } from '#adapters/db/refund-job-queue.js';
import { createOrderStaffRefundRepository } from '#adapters/db/order-staff-refunds.js';
import { createMemberCreationTransaction } from '#adapters/db/member-creation.js';
import { createMemberEmailReassignmentTransaction } from '#adapters/db/member-email-reassignment.js';
import { createEmailOutboxRepository, createEnrollmentTransactionPort, createPlatformAuthSendLog, createPlatformTransactionalPool } from '#adapters/db/email-outbox.js';
import { createEmailEventRepository } from '#adapters/db/email-events.js';
import { createPaymentTransactionPort } from '#adapters/db/payment-transaction.js';
import { createStripeWebhookSourcePort } from '#adapters/db/stripe-webhook-source.js';
import { createStripeWebhookOwnershipReader } from '#adapters/db/stripe-webhook-ownership.js';
import { createMemberErasureRequestRepository } from '#adapters/db/member-erasure-requests.js';
import { createActivityReportRepository } from '#adapters/db/activity-reports.js';
import { captureMemberSignInBinding, createMemberEventRepository, recordMemberSignIn } from '#adapters/db/member-events.js';
import { createImportAuditEventRepository } from '#adapters/db/import-audit-events.js';
import { createShopManagementKeyEventRepository } from '#adapters/db/shop-management-key-events.js';
import { createApplicationKeyRateLimitRepository, createApplicationKeyRepository } from '#adapters/db/application-keys.js';
import { createEntitlementSubjectReader } from '#adapters/db/entitlement-subjects.js';
import { createShopManagementKeyRateLimitRepository, createShopManagementKeyRepository } from '#adapters/db/shop-management-keys.js';
import {
  createImpersonationSessionRepository,
  createTenantAuditEventRepository,
} from '#adapters/db/impersonation.js';
import { createImpersonationTokenCodec } from '#adapters/crypto/impersonation-token-codec.js';
import { createImportContentRepository } from '#adapters/db/content-import.js';
import { createTenantRedirectRepository } from '#adapters/db/redirects.js';
import { createImportUsersRepository } from '#adapters/db/users-import.js';
import { createEmailSendRepository } from '#adapters/db/email-sends.js';
import { createInvoiceRepository } from '#adapters/db/invoice-repositories.js';
import {
  createFiscalArtifactRepository,
  createKsefNumberRepository,
  createKsefSubmissionJobRepository,
} from '#adapters/db/ksef-repositories.js';
import { createSchedulerRunRepository } from '#adapters/db/scheduler-runs.js';
import { createConsentEvidenceRetentionRepository } from '#adapters/db/consent-evidence-retention.js';
import {
  createAutomationIdempotencyRepository,
  createCampaignRepository,
  createCampaignSendRepository,
  createConsentConfirmationTokenRepository,
  createConsentDefinitionRepository,
  createEmailLayoutRepository,
  createMarketingAudienceRepository,
  createMarketingConsentRepository,
  createMarketingJobRepository,
  createMarketingThrottleRepository,
  createSesMaintenanceBackoffRepository,
  createSnsWebhookDeliveryRepository,
  createSuppressionRepository,
  createTenantDocumentRepository,
  createTenantSesSettingsRepository,
  createUnsubscribeTokenRepository,
} from '#adapters/db/marketing-repositories.js';
import {
  createCouponCheckoutSessionRepository,
  createCouponRedemptionRepository,
  createCouponRepository,
  createCouponStatsRepository,
  createProductPriceHistoryRepository,
} from '#adapters/db/coupon-repositories.js';
import { createNotificationFanoutJobRepository } from '#adapters/db/notification-fanout-jobs.js';
import { createNotificationFanoutBatchRepository } from '#adapters/db/notification-fanout-batches.js';
import { createPlatformAuditRepository } from '#adapters/db/platform-audit.js';
import { reseedMarkers } from '#adapters/db/reseed-guard.js';
import { runReseed } from '#adapters/db/reseed-run.js';
import { runSmokeTenantReseed } from '#adapters/db/smoke-tenant-reseed.js';
import {
  createAvatarSourceReader,
  createAccountAvatarRepository,
  createAccountAvatarTenantReader,
  createAccountIdentityReader,
  createAccountSecurityReader,
  createCourseLessonRepository,
  createLessonAttachmentRepository,
  createProductDownloadAssetRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createCheckoutConsentCaptureRepository,
  createDevEmailReader,
  createDevMagicLinkReader,
  createDevSinkPurge,
  createDmConversationRepository,
  createDmConversationStateRepository,
  createDmMessageRepository,
  createDmReportRepository,
  createEntityVersionRepository,
  createHealthPort,
  createMemberCourseProgressRepository,
  createMemberErasureRepository,
  createMemberRepository,
  createMemberSubscriptionRepository,
  createNotificationRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createPostReactionRepository,
  createMemberBlockRepository,
  createPostReportRepository,
  createPostRepository,
  createSpaceEventRepository,
  createSpaceEventRsvpRepository,
  createSpaceRepository,
  createSpaceSeenRepository,
  createSpaceSubscriptionRepository,
  createPurchaseRepository,
  createProductGrantRepository,
  createProductPriceRepository,
  createProcessedPaymentEventRepository,
  createProductRepository,
  createOnboardingStateRepository,
  createTenantAccessReader,
  createTenantApiKeyRepository,
  createApiKeyRateLimitRepository,
  createPublicRateLimitRepository,
  createCertificateAdmissionDirectory,
  createTenantDirectory,
  createTenantDomainEventRepository,
  createTenantDomainRepository,
  createTenantRepository,
  createTenantSecretRepository,
  createTenantSecretScan,
  createTermsConsentRepository,
  createThreadSubscriptionRepository,
  createUserDisplayReader,
} from '#adapters/db/repositories.js';
import { createAccountEmailChangeAuthPort, createAuth, createSessionAuthenticationReader, createAuthPort, type Auth } from '#adapters/auth/create-auth.js';
import { createEmailChangeTokenCodec } from '#adapters/crypto/email-change-token-codec.js';
import { createCheckoutTestTokenCodec } from '#adapters/crypto/checkout-test-token-codec.js';
import { createAccountEmailChangeRepository } from '#adapters/db/account-email-change.js';
import { createCheckoutTestTokenRepository } from '#adapters/db/checkout-test-tokens.js';
import { createSignInClientCrypto } from '#adapters/auth/sign-in-client-crypto.js';
import { createHostControlDns } from '#adapters/auth/host-control-dns.js';
import { createOAuth2Crypto } from '#adapters/auth/oauth2-crypto.js';
import type { SessionAuthenticationReader } from '#core/server/session-authentication.js';
import { createSignInClientRepository } from '#adapters/db/sign-in-clients.js';
import { createApiKeyCrypto } from '#adapters/auth/api-key-crypto.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { databaseHostFingerprint, databaseIdentityFingerprint } from '#adapters/crypto/database-fingerprint.js';
import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { createBackfillCursorCodec } from '#adapters/crypto/backfill-cursor-codec.js';
import { createErasedAddressBackfillRepository } from '#adapters/db/backfill-erased-addresses.js';
import type { ErasureBackfillDeps } from '#core/server/index.js';
import { createEffectiveTenantSecretResolver } from '#adapters/crypto/effective-tenant-secret-resolver.js';
import { effectiveSecretResolverOver } from '#adapters/db/effective-secret-resolver.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { createStripePaymentProvider, type StripePaymentProviderConfig } from '#adapters/payment/stripe.js';
import { createFakePaymentProvider } from '#adapters/payment/fake.js';
import { createFakeInvoicing } from '#adapters/invoicing/fake.js';
import { createIfirmaInvoicing } from '#adapters/invoicing/ifirma.js';
import { createKsefClient } from '#adapters/invoicing/ksef.js';
import { createKsefInvoicePdf } from '#adapters/invoicing/ksef-pdf.js';
import { createFa3XsdValidator, getFa3ValidatorHealth } from '#adapters/invoicing/fa3-validator.js';
import { createBunnyVideoLibrary } from '#adapters/video/bunny.js';
import { createDnsDomainProvisioner } from '#adapters/domains/dns.js';
import { createManualDomainProvisioner } from '#adapters/domains/manual.js';
import { createVercelDomainProvisioner } from '#adapters/domains/vercel.js';
import { createBunnyTokenSigner } from '#adapters/crypto/bunny-token-signer.js';
import { createS3StorageProvider } from '#adapters/storage/s3.js';
import { createAvatarImageProcessor } from '#adapters/storage/avatar-images.js';
import { createStorageCorsCache } from '#adapters/storage/cors-cache.js';
import { createDevEmailPort } from '#adapters/email/dev.js';
import { createSinkEmailPort } from '#adapters/email/sink.js';
import { createEmailNotificationChannel } from '#adapters/notifications/email.js';
import { createInAppNotificationChannel } from '#adapters/notifications/in-app.js';
import { createSesEmailPort } from '#adapters/email/ses.js';
import { createSmtpEmailPort } from '#adapters/email/smtp.js';
import { createResendEmailPort } from '#adapters/email/resend.js';
import {
  createEmailIntegrationTransportResolver,
  createResendTransactionalResolver,
  createSmtpTransactionalResolver,
  createTenantSesTransactionalResolver,
} from '#adapters/email/transactional-resolvers.js';
import { createSesMarketingSender, readSesQuota } from '#adapters/email/marketing-ses.js';
import { createDevMarketingSender } from '#adapters/email/dev-marketing.js';
import type { EffectiveEmailTransport, EffectiveTenantConfigReader } from '#core/server/index.js';
import { createMarketingSesCredentialResolver } from '#adapters/email/marketing-credentials.js';
import { createSesOnboardingControlPlane } from '#adapters/email/ses-onboarding.js';
import { createSnsVerifier } from '#adapters/crypto/sns.js';
import { createCronMarketingScheduler, createDevMarketingScheduler } from '#adapters/scheduler/marketing.js';
import type {
  LessonEditionRepository,
  LessonEditionTransaction,
  CourseWriteTransaction,
  ActivityReportRepository,
  AccountEmailChangeAuthPort,
  AccountEmailChangeRepository,
  AccountIdentityReader,
  AccountSecurityReader,
  EmailChangeTokenCodec,
  CheckoutTestTokenCodec,
  CheckoutTestTokenRepository,
  AppErrorTelemetry,
  ApiKeyCrypto,
  AuthPort,
  Clock,
  CheckoutConsentCaptureRepository,
  CouponCheckoutSessionRepository,
  CouponRedemptionRepository,
  CouponManagementRepository,
  CouponStatsRepository,
  PaymentProvider,
  PlatformTransactionalPool,
  SecretCrypto,
  TenantSecretRepository,
  TenantSecretResolver,
  CourseLessonIdLookup,
  CourseLessonRepository,
  LessonAttachmentRepository,
  ProductDownloadAssetRepository,
  CourseModuleRepository,
  CourseRepository,
  CourseArchiveRepository,
  DevEmailReader,
  DiscussionLinkPort,
  EntityVersionRepository,
  EmailPort,
  EmailOutboxRepository,
  EmailHmac,
  EmailIntegrationTransportResolver,
  EmailEventRepository,
  EmailSendRepository,
  EmailLayoutRepository,
  AutomationIdempotencyRepository,
  CampaignRepository,
  CampaignSendRepository,
  ConsentConfirmationTokenRepository,
  ConsentDefinitionRepository,
  EnrollmentTransactionPort,
  MemberCreationTransaction,
  MemberEmailReassignmentTransaction,
  PaymentTransactionPort,
  StripeWebhookSourcePort,
  DevMagicLinkReader,
  DevSinkPurge,
  StorageProvider,
  StorageCorsCache,
  BunnyTokenSigner,
  HealthPort,
  IdGenerator,
  TokenGenerator,
  ImpersonationSessionRepository,
  ImpersonationTokenCodec,
  TenantAuditEventRepository,
  ImportAuditEventRepository,
  ShopManagementKeyEventRepository,
  ShopManagementKeyRateLimitRepository,
  ApplicationKeyRateLimitRepository,
  ApplicationKeyRepository,
  EntitlementSubjectReader,
  ShopManagementKeyRepository,
  SignInClientDeps,
  PlatformSignInClientDeps,
  ImportRedirectRepository,
  ImportContentRepository,
  ImportUsersReader,
  ImportUsersRepository,
  InvoiceRepository,
  InvoicingPort,
  ContentHash,
  Fa3Validator,
  FiscalArtifactRepository,
  KsefClientPort,
  KsefCredentialResolver,
  KsefNumberRepository,
  KsefInvoicePdf,
  KsefSubmissionJobRepository,
  MemberCourseProgressRepository,
  MemberErasureRequestRepository,
  DmConversationRepository,
  DmConversationStateRepository,
  DmReportRepository,
  MemberBlockRepository,
  DmMessageRepository,
  MemberErasurePort,
  MemberEventRepository,
  MemberRepository,
  MemberSubscriptionRepository,
  MarketingAudienceRepository,
  MarketingConsentRepository,
  MarketingThrottleRepository,
  MarketingSesCredentialResolver,
  MemberOrderListReader,
  NotificationChannelPort,
  NotificationFanoutJobRepository,
  NotificationFanoutBatchRepository,
  NotificationRepository,
  OrderRepository,
  OrderDetailRepository,
  OrderRefundJobRepository,
  FreeCheckoutFulfilmentRepository,
  InvoiceCrossBorderDeps,
  ListLayoutRepository,
  PaymentEventRejectionRepository,
  OrderStaffRefundRepository,
  PaymentRefundRepository,
  StripeWebhookOwnershipReader,
  PostRepository,
  PlatformAuditRepository,
  PlatformDataResetPort,
  PostReportRepository,
  PurchaseRepository,
  ProductBatchReader,
  ProductMetadataRepository,
  ProductPublicationRepository,
  ProductGrantRepository,
  ProductPriceRepository,
  ProductPriceHistoryRepository,
  ProcessedPaymentEventRepository,
  ProductRepository,
  ProductDraftRepository,
  OnboardingStateRepository,
  PostReactionRepository,
  RealtimeBusPort,
  SpaceEventRepository,
  SpaceEventRsvpRepository,
  SpaceRepository,
  SpaceSeenRepository,
  SpaceSubscriptionRepository,
  TenantAccessReader,
  TenantApiKeyRepository,
  ApiKeyRateLimitRepository,
  PublicRateLimitRepository,
  VatRegister,
  DomainProvisioner,
  TenantDirectory,
  CertificateAdmissionDirectory,
  TenantDomainEventRepository,
  TenantDomainRepository,
  TenantRepository,
  TermsConsentRepository,
  SchedulerPort,
  SchedulerRunRepository,
  SesMarketingSender,
  MarketingUncertainPolicy,
  SesMarketingQuotaReader,
  SesOnboardingControlPlane,
  SnsVerifier,
  SnsWebhookDeliveryRepository,
  SuppressionRepository,
  TenantDocumentRepository,
  TenantSesSettingsRepository,
  TransactionalEmailSender,
  UnsubscribeTokenRepository,
  ThreadSubscriptionRepository,
  UserDisplayReader,
  AccountAvatarRepository,
  AccountAvatarTenantReader,
  AvatarImageProcessor,
  AvatarSourceReader,
  VideoLibraryPort,
} from '#core/server/index.js';
import { campaignTick, CONSENT_EVIDENCE_PURGE_BATCH_SIZE, CONSENT_EVIDENCE_PURGE_INTERVAL_MS, CONSENT_EVIDENCE_PURGE_TIME_BUDGET_MS, createLayeredTransactionalEmailSender, createScheduledMaintenanceBackoff, createSesWebhookBaseUrlResolver, createProviderWebhookOriginResolver, createServerSurfaceLinks, createSmokeTenantSilencedCredentials, dispatchAutoInvoiceJobs, dispatchEmailBatch, dispatchFreeCheckoutFulfilments, dispatchOrderRefundJobs, dispatchKsefJob, drainNotificationFanoutJobs, enforceTermsConsent, fulfillStripeWebhook, importGoogleAvatar, marketingRetentionCutoff, purgeExpiredConsentEvidence, refreshSesIdentity, resolveTenant, runMarketingRetentionJobs, runReputationAlerts, runScheduledMarketingJobs, runScheduledDomainChecks, type SmokeTenantReseedDeps, type SanitizeStagingSecretsDeps, SES_IDENTITY_REFRESH_INTERVAL_MS, customAccountDomainAddedAt, sweepLapsedImpersonations, validateTermsConsent, type DispatchAutoInvoiceJobsResult, type DispatchEmailBatchResult, type DispatchFreeCheckoutFulfilmentsOptions, type DispatchFreeCheckoutFulfilmentsResult, type DispatchOrderRefundJobsOptions, type DispatchOrderRefundJobsResult, type NotificationFanoutDrainResult, type ScheduledDomainCheckResult } from '#core/server/index.js';
import { safeLogMessage } from '#core/server/log-safety.js';
import {
  DEMO_SEED_PASSWORD,
  canonicalPublicDnsHost,
  isProductionEnvironment,
  err,
  ok,
  parsePlatformOwnerEmails,
  resettableEnvironment,
  configuredPasswordsRequiredOn,
  publicDemoFixtureRefusal,
  resolveSmokeTenantPasswords,
  stripeModeFromKey,
  targetsProductionData,
  type AppError,
  type KsefEnvironment,
  type Order,
  type ResettableEnvironment,
  type SmokeTenantPasswords,
  type Result,
  type ShopManagementKeysSwitch,
  type TenantCreationMode,
} from '#core/domain/index.js';
import { isLocalHostname } from '#core/domain/network.js';
import { communityEventPath, communityPostPath, communitySpacePath, conversationPath, lessonPath, TENANT_HEADER, type SecretFingerprint } from '#core/contract/index.js';

import { createCoalescedRunner, createDeferredCoalescedRunner } from './coalesced-runner.js';
import { schedulerContext, snsWebhookContext } from './marketing-worker-context.js';
import { recordAppError } from './telemetry.js';
import { type Env, isLocalDevelopmentEnvironment } from './env.js';
import { selectPublicRateLimitPolicies, wiresRealPickupPointDirectory, type PublicRateLimitPolicies } from './public-rate-limit.js';
import { lookupBudgetSpentOnError } from './parcel-locker-budget.js';
import { CERTIFICATE_ADMISSION_POOL } from './node-server-limits.js';
import { createRealtimeTransport } from './realtime-transport.js';
import { secretFingerprintsOf, selectSecretFingerprintReadSecret } from './secret-fingerprints.js';
import type { OAuth2RouteDeps } from './oauth2-routes.js';
import { APP_VERSION } from './version.js';

interface DevEndpoints {
  simulatedPayments: boolean;
  exposeMagicLinks: boolean;
}

interface AuthConfig {
  googleEnabled: boolean;
  googleClientId?: string | null;
}

/**
 * Present only on disposable deployments. Production composes `undefined`, so
 * the reset route is never registered and answers 404 for every caller.
 */
export interface PlatformResetAppDeps {
  environment: ResettableEnvironment;
  ownerEmails: readonly string[];
  productionDatabaseFingerprint: string | null;
  dataReset: PlatformDataResetPort;
  audit: PlatformAuditRepository;
}

interface DeploymentIdentity {
  environment: string;
  production: boolean;
  commit: string | null;
  databaseFingerprint: string | null;
}

interface KsefAppDeps {
  environment: KsefEnvironment;
  credentials: KsefCredentialResolver;
  numbers: KsefNumberRepository;
  artifacts: FiscalArtifactRepository;
  hash: ContentHash;
  validator: Fa3Validator;
  pdf: KsefInvoicePdf;
  client: KsefClientPort;
  jobs: KsefSubmissionJobRepository;
  dispatchSecret: string;
  dispatch(): Promise<Result<{
    processed: boolean;
    invoiceId: string | null;
    processedCount: number;
  }, AppError>>;
}

interface ShipxIntegrationDeps {
  shipx: ShipxClients;
  shipxShipments: ShipxShipmentRepository;
  shipxSettings: ShipxSettingsRepository;
  shipxConfig: Pick<EffectiveTenantConfigReader, 'readShipx'>;
  secretCrypto: SecretCrypto;
  shipxSender: ShipxSenderStore;
  wait(milliseconds: number): Promise<void>;
  tracking: ShipmentTrackingRepository;
  dispatchCarrier: NonNullable<ShipxOrderDeps['dispatchCarrier']>;
}

interface SweepTick {
  deadlineAt?: number;
}

interface AccountEmailChangeAppDeps {
  auth: AccountEmailChangeAuthPort;
  requests: AccountEmailChangeRepository;
  tokens: EmailChangeTokenCodec;
}

export interface AppDeps extends SignInClientDeps {
  signInClientActivation: PlatformSignInClientDeps;
  oauth2?: OAuth2RouteDeps;
  sessionAuthentication: SessionAuthenticationReader;
  purchaseSmoke: PurchaseSmokeRepository;
  purchaseSmokeTransaction: PurchaseSmokeTransaction;
  metaCapi?: MetaCapiDispatchDeps;
  consumerSales?: ConsumerSalesRepository;
  renderQrPng?: (url: string) => Promise<Uint8Array>;
  telemetryTenantDirectory: TelemetryTenantDirectory;
  telemetryStore?: TelemetryStoreDeps;
  telemetry: AppErrorTelemetry;
  auth: Pick<
    Auth,
    | 'handler'
    | 'setMagicLinkDeliveryContext'
    | 'clearMagicLinkDeliveryContext'
    | 'setResetPasswordDeliveryContext'
    | 'clearResetPasswordDeliveryContext'
    | 'setEmailVerificationDeliveryContext'
    | 'clearEmailVerificationDeliveryContext'
    | 'flushAuthEmails'
  >;
  authPort: AuthPort;
  products: ProductRepository & ProductBatchReader & ProductMetadataRepository & ProductPublicationRepository;
  productDrafts: ProductDraftRepository;
  courses: CourseRepository & CourseArchiveRepository;
  modules: CourseModuleRepository;
  lessons: CourseLessonRepository & CourseLessonIdLookup;
  redirects: ImportRedirectRepository;
  attachments: LessonAttachmentRepository;
  downloadAssets: ProductDownloadAssetRepository;
  downloadCopies: DownloadCopyRepository;
  downloadCopyOrders: DownloadCopyOrderReader;
  downloadCopyCrypto: DownloadCopyCrypto;
  downloadPersonaliser: DownloadPersonaliser;
  personalisationMaxBytes: number;
  personalisationSlots: PersonalisationSlots;
  entityVersions: EntityVersionRepository;
  lessonEditions: LessonEditionRepository;
  lessonEditionTransaction: LessonEditionTransaction;
  courseWrites: CourseWriteTransaction;
  userDisplays: UserDisplayReader;
  avatarSources: AvatarSourceReader;
  accountAvatars: AccountAvatarRepository;
  accountAvatarTenants: AccountAvatarTenantReader;
  avatarImages: AvatarImageProcessor;
  members: MemberRepository;
  memberEvents: MemberEventRepository;
  subscriptionCancellations?: SubscriptionCancellationRepository;
  subscriptionCancellationCredentials?: SubscriptionCancellationCredentials;
  memberErasure: MemberErasurePort;
  erasureRequests: MemberErasureRequestRepository;
  emailHmac?: EmailHmac;
  posts: PostRepository;
  reports: PostReportRepository;
  threadSubscriptions: ThreadSubscriptionRepository;
  spaces: SpaceRepository;
  reactions: PostReactionRepository;
  spaceSubscriptions: SpaceSubscriptionRepository;
  spaceSeen: SpaceSeenRepository;
  events: SpaceEventRepository;
  eventRsvps: SpaceEventRsvpRepository;
  dmConversations: DmConversationRepository;
  dmMessages: DmMessageRepository;
  dmConversationStates: DmConversationStateRepository;
  dmReports: DmReportRepository;
  memberBlocks: MemberBlockRepository;
  notifications: NotificationRepository;
  notificationChannels: NotificationChannelPort[];
  fanoutJobs: NotificationFanoutJobRepository;
  fanoutBatches: NotificationFanoutBatchRepository;
  dispatchNotificationFanout(tenantId: string): void;
  realtimeBus: RealtimeBusPort;
  links: DiscussionLinkPort;
  progress: MemberCourseProgressRepository;
  grants: ProductGrantRepository;
  prices: ProductPriceRepository;
  orders: OrderRepository & MemberOrderListReader;
  orderDetails?: OrderDetailRepository;
  billingLookup?: { register: VatRegister; buckets: PublicRateLimitRepository; clock: Clock };
  orderRefundJobs?: Pick<OrderRefundJobRepository, 'findByOrderId'>;
  orderStaffRefunds?: OrderStaffRefundRepository;
  orderVerification?: OrderVerificationRepository;
  orderFulfilment?: OrderFulfilmentRepository;
  orderPersonalizations?: OrderPersonalizationRepository;
  orderDeliveries?: OrderDeliveryRepository;
  orderChangeFeed?: OrderChangeFeedDeps;
  buyerTimeline?: BuyerTimelineRepository;
  buyerConversations?: BuyerConversationRepository;
  shipxIntegration?: ShipxIntegrationDeps;
  furgonetka?: FurgonetkaSettingsDeps;
  furgonetkaPurchase?: FurgonetkaPurchaseDeps;
  furgonetkaFakePurchase?: FurgonetkaPurchaseDeps;
  furgonetkaWebhook?: FurgonetkaWebhookDeps;
  shipxWebhook?: ShipxWebhookDeps;
  furgonetkaCheckout?: FurgonetkaCheckoutDirectory;

  pickupPoints?: PickupPointDirectory;
  paymentRefunds: PaymentRefundRepository;
  subscriptions: MemberSubscriptionRepository;
  stripeWebhookOwnership: StripeWebhookOwnershipReader;
  processedPaymentEvents: ProcessedPaymentEventRepository;
  paymentEventRejections: PaymentEventRejectionRepository;
  listLayouts: ListLayoutRepository;
  pushDevices: PushDeviceRepository;
  pushSender: PushSenderPort;
  purchases: PurchaseRepository;
  tenantApiKeys: TenantApiKeyRepository;
  impersonations: ImpersonationSessionRepository;
  auditEvents: TenantAuditEventRepository;
  organizations: OrganizationRepository;
  organizationMembers: OrganizationMemberRepository;
  organizationAudit: OrganizationAuditRepository;
  organizationWorkspaces: OrganizationWorkspaceRepository;
  organizationSecrets: OrganizationSecretRepository;
  organizationStripe: OrganizationStripeRepository;
  organizationStripeWebhook: OrganizationStripeWebhookReader;
  stripeWebhookSource: StripeWebhookSourcePort;
  workspacePaymentSources: WorkspacePaymentSourceRepository;
  workspaceEmailSources: WorkspaceEmailSourceRepository;
  workspaceInvoicingSources: WorkspaceInvoicingSourceRepository;
  workspaceShippingSources: WorkspaceShippingSourceRepository;
  workspaceFurgonetkaSources: WorkspaceFurgonetkaSourceRepository;
  workspaceStorageSources: WorkspaceStorageSourceRepository;
  organizationStorage: OrganizationStorageRepository;
  tenantConfigSources: TenantConfigSourceRepository;
  configSources: Pick<EffectiveTenantConfigReader, 'readInvoicing' | 'findInheritedSettings' | 'findInheritedSecret' | 'findInheritedStorage'>;
  team: TenantTeamRepository;
  impersonationTokens: ImpersonationTokenCodec;
  secureCookies: boolean;
  importAuditEvents: ImportAuditEventRepository;
  shopManagementKeyEvents: ShopManagementKeyEventRepository;
  shopManagementKeys: ShopManagementKeyRepository;
  shopManagementKeyRateLimits: ShopManagementKeyRateLimitRepository;
  applicationKeys: ApplicationKeyRepository;
  applicationKeyRateLimits: ApplicationKeyRateLimitRepository;
  entitlementSubjects: EntitlementSubjectReader;
  changeProposals: ChangeProposalRepository;
  changeProposalEvents: ChangeProposalEventRepository;
  changeProposalGroups: ChangeProposalGroupRepository;
  changeProposalTargetLabels: ChangeProposalTargetLabelReader;
  changeProposalOwnerNotifier: ChangeProposalOwnerNotifier;
  changeProposalPeople: ChangeProposalPeopleReader;
  changeProposalTransaction: ChangeProposalTransaction;
  quarantinedImages: QuarantinedImageRepository;
  keyDownloadFiles: KeyDownloadFileRepository;
  keyDownloadAttach: KeyDownloadAttachRepository;
  shopCourseCatalog: ShopCourseCatalogReader;
  shopCouponCatalog: ShopCouponCatalogReader;
  importContent: ImportContentRepository;
  importUsersReader: ImportUsersReader;
  importUsers: ImportUsersRepository;
  contentHash: ContentHash;
  activityReports: ActivityReportRepository;
  apiKeyRateLimits: ApiKeyRateLimitRepository;
  importDailyMemberRecordLimit: number;
  importHourlyValidationRecordLimit: number;
  importDailyRecordLimit: number;
  rateLimitBuckets: PublicRateLimitRepository;
  publicRateLimitPolicies: PublicRateLimitPolicies;
  m2mTransactionalRateLimits: { perMinute: number; perDay: number };
  apiKeyCrypto: ApiKeyCrypto;
  tenantSecrets: TenantSecretRepository;
  secretCrypto: SecretCrypto;
  secretResolver: TenantSecretResolver;
  paymentSource: PaymentSourceReader;
  payment: PaymentProvider;
  stripeElementsEnabled?: boolean;
  checkoutConsentCaptures: CheckoutConsentCaptureRepository;
  invoices: InvoiceRepository;
  invoicing: InvoicingPort;
  ksef?: KsefAppDeps;
  crossBorder?: InvoiceCrossBorderDeps;
  coupons?: CouponManagementRepository;
  couponRedemptions?: CouponRedemptionRepository;
  couponCheckoutSessions?: CouponCheckoutSessionRepository;
  priceHistory?: ProductPriceHistoryRepository;
  couponStats?: CouponStatsRepository;
  videoLibrary: VideoLibraryPort;
  storage: StorageProvider;
  storageCorsCache: StorageCorsCache;
  bunnyTokenSigner: BunnyTokenSigner;
  playbackTokenTtlSeconds: number;
  email: EmailPort;
  emailSender: TransactionalEmailSender;
  emailTransports: EmailIntegrationTransportResolver;
  emailTransport: EffectiveEmailTransport;
  emailOutbox: EmailOutboxRepository;
  enrollmentTransaction: EnrollmentTransactionPort;
  memberCreation: MemberCreationTransaction;
  memberEmailReassignment: MemberEmailReassignmentTransaction;
  subscriptionAdoptionTransaction: SubscriptionAdoptionTransaction;
  paymentTransaction: PaymentTransactionPort;
  dispatchEmails(trigger: 'cron' | 'dev' | 'manual'): Promise<Result<DispatchEmailBatchResult, AppError>>;
  drainNotificationFanout(): Promise<Result<NotificationFanoutDrainResult, AppError>>;
  dispatchAutoInvoices(): Promise<Result<DispatchAutoInvoiceJobsResult, AppError>>;
  dispatchOrderRefundJobs(options?: DispatchOrderRefundJobsOptions): Promise<Result<DispatchOrderRefundJobsResult, AppError>>;
  freeCheckoutFulfilments: FreeCheckoutFulfilmentRepository;
  dispatchFreeCheckoutFulfilments(options?: DispatchFreeCheckoutFulfilmentsOptions): Promise<Result<DispatchFreeCheckoutFulfilmentsResult, AppError>>;
  dispatchOrderRefunds(): void;
  notifyOrderPaid(tenantId: string, order: Order): void;
  dispatchEmail(): void;
  emailDispatchSecret: string;
  emailDispatchCronSecret: string;
  autoInvoiceDispatchSecret: string;
  domainCheckSecret: string;
  domainRoutingCheckSecret?: string | undefined;
  operatorSecret: string;
  secretFingerprintReadSecret: string | undefined;
  secretFingerprints: readonly SecretFingerprint[];
  smokeTenantReseed?: SmokeTenantReseedDeps;
  sanitizeStagingSecrets: SanitizeStagingSecretsDeps;
  erasureBackfill: ErasureBackfillDeps;
  checkTenantDomains(): Promise<Result<ScheduledDomainCheckResult, AppError>>;
  devEmails: DevEmailReader;
  devMagicLinks: DevMagicLinkReader;
  devSinkPurge?: DevSinkPurge;
  tenantDomains: TenantDomainRepository;
  surfaceAssignments: SurfaceAssignmentRepository;
  surfaceOrigins: SurfaceOriginDeps;
  tenantDomainEvents: TenantDomainEventRepository;
  domainProvisioner: DomainProvisioner;
  tenants: TenantRepository;
  tenantDirectory: TenantDirectory;
  certificateAdmission: {
    domains: Pick<TenantDomainRepository, 'findByDomain'>;
    tenants: Pick<TenantRepository, 'findBySlug'>;
    buckets: Pick<PublicRateLimitRepository, 'claim'>;
    directory: CertificateAdmissionDirectory;
  };
  consents: TermsConsentRepository;
  onboardingState: OnboardingStateRepository;
  tenantAccess: TenantAccessReader;
  signInTelemetrySecret: string;
  accountSecurity: AccountSecurityReader;
  accountIdentities: AccountIdentityReader;
  accountEmailChange: AccountEmailChangeAppDeps;
  checkoutTestTokens: CheckoutTestTokenRepository;
  checkoutTestTokenCodec: CheckoutTestTokenCodec;
  health: HealthPort;
  ksefValidatorHealth(): Promise<'ok' | 'unavailable'>;
  appVersion: string;
  commitSha: string;
  deploymentIdentity: DeploymentIdentity;
  databaseIdentity: string | null;
  tenantCreationMode: TenantCreationMode;
  shopManagementKeysSwitch: ShopManagementKeysSwitch;
  consentTokens: TokenGenerator;
  ids: IdGenerator;
  clock: Clock;
  logger: { error(message: string): void; warn(message: string): void };
  trackBackgroundWork?: (task: Promise<unknown>) => void;
  baseDomain: string;
  platformHost: string | null;
  singleTenantMode: boolean;
  appBaseUrl: string;
  deploymentAuthOrigins: readonly string[];
  developmentWebOrigin?: string;
  developmentCustomDomainPort?: number;
  customDomainTarget: string;
  customDomainApexARecord?: string | undefined;
  devEndpoints: DevEndpoints;
  platformReset?: PlatformResetAppDeps;
  authConfig: AuthConfig;
  authTrustedProxyHeader: string | null;
  internalRoutesProxyHeader: string | null;
  marketing?: MarketingAppDeps;
  marketingContacts?: MarketingContactDeps;
  surveys?: SurveyDeps;
  salesLinkManagement?: SalesLinkDeps;
  builtinStorefront: BuiltinStorefrontSwitch;
  storefrontDocuments?: StorefrontDocumentRenderer;
  salesLinks?: SalesLinkRepository;
  checkoutSnapshots?: CheckoutSnapshotRepository;
  checkoutInlineAttempts?: CheckoutInlineAttemptRepository;
  stock: StockRepository;
  releaseExpiredStockReservations(): Promise<Result<{ released: number }, AppError>>;
  sweepQuarantinedImages(tick?: SweepTick): Promise<Result<StagingSweepOutcome, AppError>>;
  sweepKeyDownloadFiles(tick?: SweepTick): Promise<Result<StagingSweepOutcome, AppError>>;
  marketingSignup?: MarketingSignupDeps;
  marketingDirectoryJobs?: MarketingDirectoryJobs;
  marketingImportCronSecret?: string | undefined;
}

export interface MarketingAppDeps {
  emailTransport: EffectiveEmailTransport;
  confirmationTransaction: MarketingSignupTransaction;
  contactAudienceDeps?: MarketingContactAudienceDeps | undefined;
  htmlToText: HtmlToText;
  delivery: MarketingDeliveryTransaction;
  marketingOutbox: MarketingOutboxRepository;
  snsInbox: MarketingSnsInboxRepository;
  waiter: MarketingWaiter;
  runs: SchedulerRunRepository;
  events: EmailEventRepository;
  emailSends: EmailSendRepository;
  definitions: ConsentDefinitionRepository;
  marketingConsents: MarketingConsentRepository;
  confirmations: ConsentConfirmationTokenRepository;
  campaigns: CampaignRepository;
  layouts: EmailLayoutRepository;
  campaignSends: CampaignSendRepository;
  audience: MarketingAudienceRepository;
  suppressions: SuppressionRepository;
  unsubscribes: UnsubscribeTokenRepository;
  sesSettings: TenantSesSettingsRepository;
  snsDeliveries: SnsWebhookDeliveryRepository;
  platformTransactionalPool: PlatformTransactionalPool;
  documents: TenantDocumentRepository;
  idempotency: AutomationIdempotencyRepository;
  marketingSes: SesMarketingSender;
  marketingCredentials: MarketingSesCredentialResolver;
  quotaReader: SesMarketingQuotaReader | undefined;
  uncertainPolicy?: MarketingUncertainPolicy;
  sesOnboarding?: {
    controlPlane: SesOnboardingControlPlane;
    credentials: MarketingSesCredentialResolver;
  };
  throttle: MarketingThrottleRepository;
  hmac: EmailHmac;
  sns: SnsVerifier;
  scheduler: SchedulerPort;
  tickSecret: string;
  cronSecret: string;
  dispatchCampaign(tenantId: string, campaignId: string, trigger: 'cron' | 'dev' | 'manual'): Promise<Result<{
    leased: boolean;
    yieldedToTransactional: boolean;
    sent: number;
    failed: number;
    skipped: number;
  }, AppError>>;
  dispatchScheduledMarketing(trigger: 'cron' | 'dev' | 'manual'): Promise<Result<{ campaignsDispatched: number; retentionTenantsProcessed: number; identityChecksPerformed: number; reputationAlertsSent: number; tenantErrors?: MarketingTenantError[] }, AppError>>;
}

export const selectDevEndpoints = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV' | 'SIMULATED_PAYMENTS' | 'AUTH_DEV_EXPOSE_MAGIC_LINKS'>,
): DevEndpoints =>
  isLocalDevelopmentEnvironment(env)
    ? {
      simulatedPayments: env.SIMULATED_PAYMENTS,
      exposeMagicLinks: env.AUTH_DEV_EXPOSE_MAGIC_LINKS,
    }
    : { simulatedPayments: false, exposeMagicLinks: false };

export const selectPlatformReset = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV' | 'PLATFORM_OWNER_EMAILS' | 'PRODUCTION_DATABASE_FINGERPRINT' | 'DEPLOYMENT_EXPOSURE'>,
  create: () => Pick<PlatformResetAppDeps, 'dataReset' | 'audit'>,
): PlatformResetAppDeps | undefined => {
  const environment = resettableEnvironment(env.APP_ENV);
  if (environment === null || isProductionEnvironment(env)) return undefined;
  if (publicDemoFixtureRefusal(env.DEPLOYMENT_EXPOSURE) !== null) return undefined;
  return {
    environment,
    ownerEmails: parsePlatformOwnerEmails(env.PLATFORM_OWNER_EMAILS),
    productionDatabaseFingerprint: env.PRODUCTION_DATABASE_FINGERPRINT ?? null,
    ...create(),
  };
};

export const selectSmokeTenantReseed = (
  env: Pick<
    Env,
    | 'NODE_ENV'
    | 'APP_ENV'
    | 'SMOKE_MEMBER_PASSWORD'
    | 'SMOKE_CREATOR_PASSWORD'
    | 'DATABASE_URL'
    | 'PRODUCTION_DATABASE_FINGERPRINT'
    | 'DEPLOYMENT_EXPOSURE'
  >,
  create: (passwords: SmokeTenantPasswords) => Omit<SmokeTenantReseedDeps, 'environment'>,
  logger: { warn(message: string): void },
): SmokeTenantReseedDeps | undefined => {
  const resolved = resolveSmokeTenantPasswords({
    requiredOn: configuredPasswordsRequiredOn({
      production: targetsProductionData(reseedMarkers(env)),
      exposure: env.DEPLOYMENT_EXPOSURE,
    }),
    demoPassword: DEMO_SEED_PASSWORD,
    configured: {
      member: env.SMOKE_MEMBER_PASSWORD,
      creator: env.SMOKE_CREATOR_PASSWORD,
    },
  });
  if (!resolved.ok) {
    logger.warn(`Smoke tenant reseed is unavailable because ${resolved.reason}`);
    return undefined;
  }
  return {
    ...create(resolved.passwords),
    environment: env.APP_ENV ?? env.NODE_ENV ?? 'development',
  };
};

export const selectSmokeTenantTestPaymentsKey = (
  env: Pick<Env, 'SMOKE_PURCHASE_STRIPE_TEST_KEY'>,
  logger: { warn(message: string): void },
): string | undefined => {
  const key = env.SMOKE_PURCHASE_STRIPE_TEST_KEY?.trim();
  if (key === undefined || key === '') return undefined;
  if (stripeModeFromKey(key) !== 'test') {
    logger.warn('SMOKE_PURCHASE_STRIPE_TEST_KEY is ignored because it is not a Stripe test restricted key');
    return undefined;
  }
  return key;
};

export const selectOperatorSecret = (
  env: Pick<
    Env,
    | 'OPERATOR_SECRET'
    | 'PROD_OPERATOR_SECRET'
    | 'STAGING_OPERATOR_SECRET'
    | 'CRON_SECRET'
    | 'EMAIL_DISPATCH_SECRET'
  >,
): string =>
  env.OPERATOR_SECRET
  ?? env.PROD_OPERATOR_SECRET
  ?? env.STAGING_OPERATOR_SECRET
  ?? env.CRON_SECRET
  ?? env.EMAIL_DISPATCH_SECRET;

export const selectDevSinkPurge = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV'>,
  create: () => DevSinkPurge,
): DevSinkPurge | undefined =>
  isProductionEnvironment(env) ? undefined : create();

export const selectDomainProvisioner = (
  env: Pick<
    Env,
    | 'DOMAIN_PROVISIONER'
    | 'DOMAIN_CHECK_SECRET'
    | 'APP_CUSTOM_DOMAIN_TARGET'
    | 'DOMAIN_PROVISIONER_APEX_A_RECORD'
    | 'DOMAIN_PROVISIONER_TOKEN'
    | 'DOMAIN_PROVISIONER_PROJECT_ID'
    | 'DOMAIN_PROVISIONER_TEAM_ID'
    | 'DOMAIN_PROVISIONER_GIT_BRANCH'
  >,
): DomainProvisioner => {
  if (env.DOMAIN_PROVISIONER === 'dns') {
    const target = canonicalPublicDnsHost(env.APP_CUSTOM_DOMAIN_TARGET ?? '');
    if (target === null || env.DOMAIN_CHECK_SECRET === undefined) throw new Error('DNS provisioning requires a target and routing check key');
    return createDnsDomainProvisioner({ target, apexAddress: env.DOMAIN_PROVISIONER_APEX_A_RECORD, secret: env.DOMAIN_CHECK_SECRET });
  }
  return env.DOMAIN_PROVISIONER_TOKEN === undefined || env.DOMAIN_PROVISIONER_PROJECT_ID === undefined
    ? createManualDomainProvisioner()
    : createVercelDomainProvisioner({
        token: env.DOMAIN_PROVISIONER_TOKEN,
        projectId: env.DOMAIN_PROVISIONER_PROJECT_ID,
        teamId: env.DOMAIN_PROVISIONER_TEAM_ID,
        gitBranch: env.DOMAIN_PROVISIONER_GIT_BRANCH,
      });
};

export const selectTenantRouting = (
  env: Pick<Env, 'APP_BASE_DOMAIN' | 'APP_BASE_URL' | 'NODE_ENV' | 'APP_ENV' | 'TENANT_CREATION'>,
): {
  baseDomain: string;
  platformHost: string | null;
  singleTenantMode: boolean;
  tenantCreationMode: TenantCreationMode;
} => {
  const singleTenantMode = env.APP_BASE_DOMAIN === undefined;
  const creationMode = selectTenantCreationMode(env);
  return {
    baseDomain: env.APP_BASE_DOMAIN ?? new URL(env.APP_BASE_URL).hostname,
    platformHost: env.APP_BASE_DOMAIN === undefined ? null : `start.${env.APP_BASE_DOMAIN}`,
    singleTenantMode,
    tenantCreationMode: singleTenantMode && creationMode === 'open' ? 'closed' : creationMode,
  };
};

export const selectTenantCreationMode = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV' | 'TENANT_CREATION'>,
): TenantCreationMode => {
  if (env.TENANT_CREATION === 'closed') return 'closed';
  return isProductionEnvironment(env) ? 'bootstrap' : 'open';
};

export const createMultipleTenantsReporter = (
  write: (message: string) => void = (message) => { process.stderr.write(message); },
): (() => void) => {
  let reported = false;
  return () => {
    if (reported) return;
    reported = true;
    write('[tenant-routing] single-tenant mode found multiple tenants; set APP_BASE_DOMAIN to enable tenant routing\n');
  };
};

export const selectDatabasePoolOptions = (
  env: Pick<Env, 'DATABASE_POOL_MAX'>,
): { max: number } | undefined => env.DATABASE_POOL_MAX === undefined
  ? undefined
  : { max: env.DATABASE_POOL_MAX };

export const selectAuthTrustedProxyHeader = (
  env: Pick<Env, 'AUTH_TRUSTED_PROXY_HEADER'>,
): string | null => env.AUTH_TRUSTED_PROXY_HEADER === 'direct'
  ? null
  : env.AUTH_TRUSTED_PROXY_HEADER ?? null;

const httpsOrigin = (host: string | undefined): string | null => {
  if (host === undefined) return null;
  try {
    return new URL(`https://${host}`).origin;
  } catch {
    return null;
  }
};

/**
 * Preview and staging deployments answer on their own generated URL, which no
 * project-level APP_BASE_URL can name. Production trusts only its configured
 * origins.
 */
export const selectDeploymentAuthOrigins = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV' | 'VERCEL_URL' | 'VERCEL_BRANCH_URL'>,
): string[] => {
  if (isProductionEnvironment(env)) return [];
  const origins = [env.VERCEL_URL, env.VERCEL_BRANCH_URL]
    .map(httpsOrigin)
    .filter((origin): origin is string => origin !== null);
  return [...new Set(origins)];
};

export const selectTrustedAuthOrigins = (input: {
  appBaseUrl: string;
  baseDomain: string;
  port: number;
  singleTenantMode: boolean;
  customDomains: readonly string[];
}): string[] => {
  const local = isLocalHostname(input.baseDomain);
  const subdomainSchemes = local ? ['http', 'https'] as const : ['https'] as const;
  return [
    input.appBaseUrl,
    ...(input.singleTenantMode
      ? []
      : subdomainSchemes.flatMap((scheme) => [
          `${scheme}://*.${input.baseDomain}`,
          `${scheme}://*.${input.baseDomain}:${input.port}`,
        ])),
    ...input.customDomains.flatMap((domain) => [
      `https://${domain}`,
      ...(local ? [`http://${domain}:${input.port}`] : []),
    ]),
  ];
};

const VERIFIED_CUSTOM_HOST_TTL_MS = 5_000;

const VERIFIED_CUSTOM_HOST_MAX_ENTRIES = 512;

/**
 * Every authenticated API call dispatches through Better Auth, which re-checks the
 * request host, so an uncached check doubles the `tenant_domains` lookups a custom
 * domain pays per request. The window stays short enough that unverifying a domain
 * still takes effect without a deploy. A negative answer is never kept, so no sign-in
 * on a freshly verified domain gets a base-domain cookie.
 */
export const memoizeHostCheck = (
  check: (host: string) => Promise<boolean>,
  options: { ttlMs?: number; now?: () => number } = {},
): ((host: string) => Promise<boolean>) => {
  const ttlMs = options.ttlMs ?? VERIFIED_CUSTOM_HOST_TTL_MS;
  const now = options.now ?? Date.now;
  const verifiedUntil = new Map<string, number>();
  return async (host) => {
    const at = now();
    if ((verifiedUntil.get(host) ?? 0) > at) return true;
    verifiedUntil.delete(host);
    if (!(await check(host))) return false;
    while (verifiedUntil.size >= VERIFIED_CUSTOM_HOST_MAX_ENTRIES) {
      const oldest = verifiedUntil.keys().next();
      if (oldest.done) break;
      verifiedUntil.delete(oldest.value);
    }
    verifiedUntil.set(host, at + ttlMs);
    return true;
  };
};

export const verifiedCustomHostCheck = (
  tenantDomains: Pick<TenantDomainRepository, 'findByDomain'>,
  options: { now?: () => number } = {},
): ((host: string) => Promise<boolean>) =>
  memoizeHostCheck(async (host) => (await tenantDomains.findByDomain(host))?.kind === 'custom', options);

export const selectDeploymentIdentity = (
  env: Pick<Env, 'NODE_ENV' | 'APP_ENV' | 'APP_COMMIT_SHA' | 'DATABASE_URL'>,
): DeploymentIdentity => ({
  environment: env.APP_ENV ?? 'unset',
  production: isProductionEnvironment(env),
  commit: env.APP_COMMIT_SHA ?? null,
  databaseFingerprint: databaseHostFingerprint(env.DATABASE_URL),
});

const CHANGE_PROPOSAL_SWEEP_INTERVAL_MS = 50_000;

/** The Node ticker fires every second; each sweep needs at most one run per minute tick. */
const throttledSweep = (
  clock: Clock,
  sweep: (tick: SweepTick) => Promise<Result<StagingSweepOutcome, AppError>>,
): (tick?: SweepTick) => Promise<Result<StagingSweepOutcome, AppError>> => {
  let lastRunAt = Number.NEGATIVE_INFINITY;
  return async (tick = {}) => {
    const now = Date.parse(clock.nowIso());
    if (now - lastRunAt < CHANGE_PROPOSAL_SWEEP_INTERVAL_MS) return ok({ tenants: 0, removed: 0, failed: 0 });
    lastRunAt = now;
    return sweep(tick);
  };
};

export const createPaymentSecretResolvers = (
  tenantSecrets: TenantSecretRepository,
  db: Db,
  secretCrypto: SecretCrypto,
): { effective: TenantSecretResolver; workspace: WorkspaceTenantSecretResolver } => {
  const workspace = createTenantSecretResolver(tenantSecrets, secretCrypto);
  return { workspace, effective: createEffectiveTenantSecretResolver(workspace, createEffectiveTenantConfigReader(db), secretCrypto) };
};

export const stripePaymentProviderConfig = (
  resolvers: ReturnType<typeof createPaymentSecretResolvers>,
): StripePaymentProviderConfig => ({ resolver: resolvers.effective, workspaceResolver: resolvers.workspace });

export const selectApnsCredentials = (
  env: Pick<Env, 'APNS_KEY_ID' | 'APNS_TEAM_ID' | 'APNS_KEY_P8'>,
): ApnsCredentials | undefined =>
  env.APNS_KEY_ID === undefined || env.APNS_TEAM_ID === undefined || env.APNS_KEY_P8 === undefined
    ? undefined
    : { keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, privateKeyP8: env.APNS_KEY_P8 };

/**
 * Composition root — the ONLY place where env decides which adapters run.
 * Platform names (vercel, neon) may appear here and in adapters, never in core.
 */
export const createDeps = (
  env: Env,
  options: {
    clock?: Clock;
    db?: Db;
    keepAlive?: (task: Promise<unknown>) => void;
    trackBackgroundWork?: (task: Promise<unknown>) => void;
    changeProposalBounds?: ChangeProposalBoundOptions;
    storage?: StorageProvider;
  } = {},
): AppDeps & { close(): Promise<void> } => {
  const { baseDomain, platformHost, singleTenantMode, tenantCreationMode } = selectTenantRouting(env);
  const deploymentAuthOrigins = selectDeploymentAuthOrigins(env);
  const db = options.db ?? createDb(env.DB_DRIVER, env.DATABASE_URL, selectDatabasePoolOptions(env));
  const admissionDb = env.INTERNAL_PORT === undefined || options.db !== undefined ? db
    : createDb(env.DB_DRIVER, env.DATABASE_URL, CERTIFICATE_ADMISSION_POOL);
  const tenantDomains = createTenantDomainRepository(db);
  const storageCorsCache = createStorageCorsCache(db);
  const tenantDomainEvents = createTenantDomainEventRepository(db);
  const domainProvisioner = selectDomainProvisioner(env);
  const configuredDomainTarget = domainProvisioner.provider === 'dns'
    ? canonicalPublicDnsHost(env.APP_CUSTOM_DOMAIN_TARGET ?? '') : env.APP_CUSTOM_DOMAIN_TARGET;
  const customDomainTarget = configuredDomainTarget ?? platformHost ?? new URL(env.APP_BASE_URL).hostname;
  const notificationRepository = createNotificationRepository(db);
  const publicRateLimitBuckets = createPublicRateLimitRepository(db);
  const publicRateLimitPolicies = selectPublicRateLimitPolicies(env);
  const tenantRepositoryOptions = singleTenantMode
    ? {
        onMultipleTenants: createMultipleTenantsReporter(),
      }
    : undefined;
  const tenants = createTenantRepository(db, tenantRepositoryOptions);
  const tenantAccess = createTenantAccessReader(db);
  const accountSecurity = createAccountSecurityReader(db);
  const consents = createTermsConsentRepository(db);
  const tenantSecrets = createTenantSecretRepository(db);
  const ids = { nextId: () => randomUUID() };
  const clock = options.clock ?? { nowIso: () => new Date().toISOString() };
  const visualDatabaseTime = env.NODE_ENV === 'production' ? undefined : env.TOGETHER_VISUAL_CLOCK;
  const secretCrypto = createSecretCrypto(env.SECRETS_MASTER_KEY);
  const emailHmac = createEmailHmac(env.SECRETS_MASTER_KEY);
  const telemetryStore: TelemetryStoreDeps = {
    settings: createTelemetrySettingsRepository(db), outbox: createTelemetryOutbox(db), stores: createMongoTelemetryFactory(),
    secrets: tenantSecrets, crypto: secretCrypto, clock, ids,
    egress: createTelemetryEgressProbe({ declaredIp: env.PLATFORM_EGRESS_IP, endpoint: env.PLATFORM_EGRESS_ECHO_URL }),
    hidesStatistics: env.TELEMETRY_FREE_PLAN_HIDES_STATS,
  };
  const paymentSecretResolvers = createPaymentSecretResolvers(tenantSecrets, db, secretCrypto);
  const configSources = createEffectiveTenantConfigReader(db);
  const effectiveSecretResolver = effectiveSecretResolverOver(secretCrypto);
  const secretResolver = paymentSecretResolvers.effective;
  const invoiceRepository = createInvoiceRepository(db);
  const orderRepository = createOrderRepository(db);
  const stock = createStockRepository(db);
  const autoInvoiceJobs = createAutoInvoiceJobRepository(db);
  const ksefCredentials = createEffectiveKsefCredentialResolver(configSources, secretCrypto);
  const ksefNumbers = createKsefNumberRepository(db);
  const fiscalArtifacts = createFiscalArtifactRepository(db);
  const ksefJobs = createKsefSubmissionJobRepository(db);
  const liveTaxAuthorities = !isLocalDevelopmentEnvironment(env) && env.NODE_ENV !== 'test' && env.PAYMENT_PROVIDER !== 'fake';
  const crossBorder: InvoiceCrossBorderDeps = {
    settings: tenants,
    decisions: createOrderVatDecisionRepository(db),
    exchangeRates: liveTaxAuthorities ? createNbpInvoiceRates() : createFakeNbpInvoiceRates(),
    vies: liveTaxAuthorities ? createVies() : createFakeVies({ valid: new Map([['DE123456789', 'Example GmbH']]) }),
    paymentCountry: createStripePaymentCountryReader({ resolver: paymentSecretResolvers.effective }),
  };
  const contentHash = createContentHash();
  const importUsers = createImportUsersRepository(db);
  const importUsersReader: ImportUsersReader = {
    findAuthUserByEmail: importUsers.findAuthUserByEmail,
    findMemberById: importUsers.findMemberById,
    findMemberByEmail: importUsers.findMemberByEmail,
    findGrantById: importUsers.findGrantById,
    findGrantByPair: importUsers.findGrantByPair,
    findProgressById: importUsers.findProgressById,
    findProgressByPair: importUsers.findProgressByPair,
  };
  const ksefPdf = createKsefInvoicePdf();
  const fa3Validator = createFa3XsdValidator();
  const ksefClient = createKsefClient({
    baseUrls: {
      test: env.KSEF_TEST_BASE_URL,
      production: env.KSEF_PRODUCTION_BASE_URL,
    },
  });
  const ksefSubmissionDeps = {
    invoices: invoiceRepository,
    artifacts: fiscalArtifacts,
    credentials: ksefCredentials,
    ksef: ksefClient,
    hash: contentHash,
    ids,
    clock,
    retry: {
      baseMs: 1000,
      capMs: 15 * 60 * 1000,
      jitter: () => Math.floor(Math.random() * 250),
    },
    jobs: ksefJobs,
  };
  const dispatchKsef = () => dispatchKsefJob({ ...ksefSubmissionDeps, logger });
  const payment =
    env.PAYMENT_PROVIDER === 'stripe'
      ? createStripePaymentProvider(stripePaymentProviderConfig(paymentSecretResolvers))
      : createFakePaymentProvider(secretResolver);
  const devEmail = createDevEmailPort(db, clock);
  const email =
    env.EMAIL_PROVIDER === 'ses'
      ? createSesEmailPort({ from: env.EMAIL_FROM ?? '' })
      : env.EMAIL_PROVIDER === 'smtp'
        ? createSmtpEmailPort({
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            secure: env.SMTP_SECURE,
            from: env.EMAIL_FROM ?? '',
            ...(env.SMTP_USER === undefined ? {} : { user: env.SMTP_USER }),
            ...(env.SMTP_PASSWORD === undefined ? {} : { password: env.SMTP_PASSWORD }),
          })
        : devEmail;
  const emailOutbox = createEmailOutboxRepository(db, env.EMAIL_DISPATCH_ATTEMPTS_CAP);
  const emailEvents = createEmailEventRepository(db);
  const emailSends = createEmailSendRepository(db, emailHmac);
  const schedulerRuns = createSchedulerRunRepository(db);
  const impersonations = createImpersonationSessionRepository(db);
  const auditEvents = createTenantAuditEventRepository(db);
  const consentEvidenceRetention = createConsentEvidenceRetentionRepository(db);
  const definitions = createConsentDefinitionRepository(db);
  const marketingConsents = createMarketingConsentRepository(db);
  const confirmations = createConsentConfirmationTokenRepository(db);
  const campaigns = createCampaignRepository(db);
  const layouts = createEmailLayoutRepository(db);
  const campaignSends = createCampaignSendRepository(db);
  const writeLog = (message: string): void => {
    process.stderr.write(`${safeLogMessage(message)}\n`);
  };
  const logger = { error: writeLog, warn: writeLog };
  const directoryDeps = { ids, clock, hmac: emailHmac, contentHash: { sha256: (value: string) => createHash('sha256').update(value).digest('hex') } };
  const marketingContacts = { ...createMarketingImportTransactionRepos(db, directoryDeps), transaction: createMarketingImportTransaction(db, directoryDeps), ...directoryDeps };
  const contactAudienceDeps = { contactAudience: createMarketingContactAudienceRepository(db, directoryDeps), contactCampaigns: createMarketingContactCampaignTransaction(db, { ...directoryDeps, logger }), directory: marketingContacts, clock };
  const audience = createMarketingAudienceRepository(db);
  const suppressions = createSuppressionRepository(db);
  const unsubscribes = createUnsubscribeTokenRepository(db);
  const sesSettings = createTenantSesSettingsRepository(db);
  const snsDeliveries = createSnsWebhookDeliveryRepository(db);
  const documents = createTenantDocumentRepository(db);
  const idempotency = createAutomationIdempotencyRepository(db);
  const marketingJobs = createMarketingJobRepository(db);
  const sesOnboardingControlPlane = createSesOnboardingControlPlane();
  const routing = { appBaseUrl: env.APP_BASE_URL, baseDomain, singleTenantMode };
  const surfaceAssignments = createSurfaceAssignmentRepository(db);
  const surfaceOrigins: SurfaceOriginDeps = { ...routing, tenantDomains, surfaceAssignments, clock };
  const surfaceLinks = createServerSurfaceLinks(tenants, surfaceOrigins);
  const surfaceLink = surfaceLinks.origin;
  const providerWebhookOrigin = createProviderWebhookOriginResolver(tenants, { ...routing, tenantDomains });
  const furgonetkaProvider = env.PAYMENT_PROVIDER === 'fake'
    ? createFakeFurgonetkaProvider()
    : env.FURGONETKA_HTTP === 'enabled' ? createFurgonetkaHttpProvider() : undefined;
  const organizationMembers = createOrganizationMemberRepository(db);
  const furgonetka: FurgonetkaSettingsDeps | undefined = furgonetkaProvider === undefined ? undefined : {
    store: createFurgonetkaSettingsStore(db, ids),
    organizationStore: createOrganizationFurgonetkaSettingsStore(db, ids),
    organizationMembers,
    appBaseUrl: env.APP_BASE_URL,
    clock, ids, secretCrypto,
    studioOrigin: (tenantId: string) => surfaceLink(tenantId, 'studio'),
    checkoutOrigin: (tenantId: string) => surfaceLink(tenantId, 'checkout'),
    mainOrigin: (tenantId: string) => surfaceLink(tenantId, 'main'),
    provider: furgonetkaProvider,
    randomState: () => randomBytes(32).toString('base64url'),
    hashState: (state: string) => createHash('sha256').update(state).digest('hex'),
    wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
  const metaCapiReaders = (connection: Db) => {
    const connectionTenants = createTenantRepository(connection, tenantRepositoryOptions);
    return {
      tenants: connectionTenants,
      secrets: effectiveSecretResolver(connection),
    };
  };
  const { unsubscribeBaseUrl } = surfaceLinks;
  const sesWebhookBaseUrl = createSesWebhookBaseUrlResolver({
    tenants,
    routing: { appBaseUrl: env.APP_BASE_URL, baseDomain, singleTenantMode },
  });
  const delivery = createMarketingDeliveryTransaction(db, secretCrypto);
  const deliveryRepos = createMarketingDeliveryRepos(db, secretCrypto);
  const waiter = createMarketingWaiter();
  const marketingThrottle = createMarketingThrottleRepository(db);
  const production = isProductionEnvironment(env);
  const devEndpoints = selectDevEndpoints(env);
  const devSinkPurge = selectDevSinkPurge(env, () => createDevSinkPurge(db));
  const platformReset = selectPlatformReset(env, () => ({
    dataReset: { run: () => runReseed(db, reseedMarkers(env), env.DEPLOYMENT_EXPOSURE) },
    audit: createPlatformAuditRepository(db),
  }));
  const smokeTenantReseed = selectSmokeTenantReseed(env, (passwords) => {
    const testPaymentsKey = selectSmokeTenantTestPaymentsKey(env, logger);
    return {
      reseed: { run: () => runSmokeTenantReseed(db, { passwords, purchaseFixtures: testPaymentsKey !== undefined, nowIso: clock.nowIso, exposure: env.DEPLOYMENT_EXPOSURE }) },
      platformAudit: createPlatformAuditRepository(db),
      ids,
      clock,
      ...(testPaymentsKey === undefined ? {} : {
        testPayments: {
          restrictedKey: testPaymentsKey,
          configure: {
            appBaseUrl: env.APP_BASE_URL,
            baseDomain,
            singleTenantMode,
            payment,
            tenantSecrets,
            secretCrypto,
            ids,
            clock,
            logger,
          },
        },
      }),
    };
  }, logger);
  const sanitizeStagingSecrets: SanitizeStagingSecretsDeps = {
    ...reseedMarkers(env),
    secrets: createTenantSecretScan(db),
    sanitizeFurgonetka: () => sanitizeFurgonetkaConnections(db, secretCrypto, ids),
    removeCopiedSignInState: () => removeCopiedSignInState(db),

    secretCrypto,
    platformAudit: createPlatformAuditRepository(db),
    environment: env.APP_ENV ?? env.NODE_ENV ?? 'development',
    ids,
    clock,
  };
  const invoicing = production ? createIfirmaInvoicing() : createFakeInvoicing();
  const dispatchAutoInvoices = () => dispatchAutoInvoiceJobs({
    jobs: autoInvoiceJobs,
    invoices: invoiceRepository,
    invoicing,
    orderDetails: orderRepository,
    tenants,
    tenantSecrets,
    secretCrypto,
    configSources,
    ids,
    clock,
    ksef: {
      environment: env.KSEF_ENVIRONMENT,
      credentials: ksefCredentials,
      numbers: ksefNumbers,
      artifacts: fiscalArtifacts,
      hash: contentHash,
      validator: fa3Validator,
      pdf: ksefPdf,
      client: ksefClient,
    },
    crossBorder,
  });
  const emailTransport = deliveryRepos.emailTransport;
  const tenantMarketingCredentials = createMarketingSesCredentialResolver(emailTransport);
  const platformTransactionalPool = createPlatformTransactionalPool(db);
  const tenantSesTransactional = createTenantSesTransactionalResolver(
    sesSettings,
    emailTransport,
    { readiness: { ensure: (_tenantId, credentials, settings) => ensureTransactionalSesConfiguration(credentials, settings, sesOnboardingControlPlane) }, logger },
    production ? createSesEmailPort : () => email,
  );
  const smtpTransactional = createSmtpTransactionalResolver(
    emailTransport,
    production ? createSmtpEmailPort : () => email,
  );
  const resendTransactional = createResendTransactionalResolver(
    emailTransport,
    production ? createResendEmailPort : () => email,
  );
  const emailTransports = createEmailIntegrationTransportResolver({
    smtp: smtpTransactional,
    ses: tenantSesTransactional,
    resend: resendTransactional,
  }, emailTransport);
  const transactionalEmail = createLayeredTransactionalEmailSender({
    transports: emailTransports,
    platform: email,
    pool: platformTransactionalPool,
    platformLimit: 1000,
    ...(production ? { smokeTenantSink: createSinkEmailPort(writeLog) } : {}),
  });
  const marketingCredentials: MarketingSesCredentialResolver = production
    ? createSmokeTenantSilencedCredentials(tenantMarketingCredentials)
    : { resolve: async () => ok({ accessKeyId: 'dev', secretAccessKey: 'dev', region: 'eu-central-1' }) };
  const marketingSes = production
    ? createSesMarketingSender()
    : createDevMarketingSender(devEmail);
  const marketingDispatchPolicy: MarketingDispatchPolicy = {
    sesTimeoutMs: env.MARKETING_SES_SEND_TIMEOUT_MS,
    uncertainExpiryMinutes: env.MARKETING_UNCERTAIN_EXPIRY_MINUTES,
    maxTransientFailures: env.MARKETING_OUTBOX_MAX_TRANSIENT_FAILURES,
  };
  const snsTestCert = env.SNS_TEST_CERT_PEM_BASE64 === undefined
    ? null
    : Buffer.from(env.SNS_TEST_CERT_PEM_BASE64, 'base64').toString('utf8');
  const sns = createSnsVerifier(snsTestCert === null ? {} : { fetchText: async () => snsTestCert });
  const devScheduler = production ? null : createDevMarketingScheduler();
  const scheduler = devScheduler ?? createCronMarketingScheduler();
  const quotaReader: SesMarketingQuotaReader | undefined = production
    ? { read: (credentials) => readSesQuota(credentials) }
    : undefined;
  const tokens = { nextToken: () => randomBytes(24).toString('base64url') };
  const dispatchDeps = {
    emailOutbox,
    events: emailEvents,
    email: transactionalEmail,
    clock,
    logger,
    batchSize: Math.max(1, Math.floor(env.EMAIL_DISPATCH_RATE_PER_SECOND * env.EMAIL_DISPATCH_INTERVAL_MS / 1000)),
    attemptsCap: env.EMAIL_DISPATCH_ATTEMPTS_CAP,
    backoffBaseMs: env.EMAIL_DISPATCH_BACKOFF_BASE_MS,
    backoffCapMs: env.EMAIL_DISPATCH_BACKOFF_CAP_MS,
    ids,
    runs: schedulerRuns,
  };
  const dispatchEmails = (trigger: 'cron' | 'dev' | 'manual') => dispatchEmailBatch({ ...dispatchDeps, trigger });
  const dispatchEmail = createCoalescedRunner(async () => {
    const result = await dispatchEmails('dev');
    if (!result.ok) process.stderr.write(`[email-outbox] opportunistic dispatch failed: ${safeLogMessage(result.error.message)}\n`);
  }, options.keepAlive);
  const freeCheckoutFulfilments = createFreeCheckoutFulfilmentRepository(db);
  const runOrderRefundDispatch = (dispatchOptions: DispatchOrderRefundJobsOptions = {}) => dispatchOrderRefundJobs({
    refundJobs: createRefundJobQueue(db),
    orderDetails: orderRepository,
    members: createMemberRepository(db),
    payment,
    tenants,
    tenantAccess,
    surfaceOrigins,
    clock,
    logger,
    dispatchEmail,
  }, dispatchOptions);
  const dispatchOrderRefunds = createDeferredCoalescedRunner(async () => {
    const result = await runOrderRefundDispatch();
    if (!result.ok) process.stderr.write(`[order-refund] opportunistic dispatch failed: ${safeLogMessage(result.error.message)}\n`);
  }, options.keepAlive);
  const dispatchNotificationFanout: AppDeps['dispatchNotificationFanout'] = createDeferredCoalescedRunner(async () => {
    const result = await drainNotificationFanoutJobs(deps);
    if (!result.ok) process.stderr.write(`[notification-fanout] opportunistic dispatch failed: ${safeLogMessage(result.error.message)}\n`);
  }, options.keepAlive);
  const pushDevices = createPushDeviceRepository(db);
  const pushSender = createApnsSender({
    credentials: selectApnsCredentials(env),
    bundleId: env.APNS_BUNDLE_ID,
    log: isLocalDevelopmentEnvironment(env) ? undefined : writeLog,
  });
  const orderPaidPushDeps = { pushDevices, pushSender, members: createMemberRepository(db), tenants, tenantAccess };
  const notifyOrderPaid: AppDeps['notifyOrderPaid'] = (tenantId, order) => {
    if (!pushSender.configured) return;
    const task = notifyStaffOfPaidOrder(tenantId, order, orderPaidPushDeps).catch((error: unknown) => {
      writeLog(`[push] order-paid notification failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    });
    options.keepAlive?.(task);
  };
  const refreshMarketingQuota = async (tenantId: string) => {
    const settings = await sesSettings.findByTenant(tenantId);
    if (production && settings !== null && (settings.quotaRefreshedAt === null
      || Date.parse(clock.nowIso()) - Date.parse(settings.quotaRefreshedAt) >= 15 * 60 * 1000)) {
      const credentials = await marketingCredentials.resolve(tenantId);
      if (credentials.ok) {
        const quota = await readSesQuota(credentials.value);
        if (quota.ok) {
          await sesSettings.upsert(tenantId, {
            ...settings,
            quotaRatePerSec: quota.value.ratePerSecond,
            quotaDaily: quota.value.daily,
            quotaSentLast24Hours: quota.value.sentLast24Hours,
            quotaRefreshedAt: clock.nowIso(),
            inSandbox: quota.value.inSandbox,
          });
        }
      }
    }
  };
  const dispatchCampaign = async (tenantId: string, campaignId: string, trigger: 'cron' | 'dev' | 'manual', deadlineAt = new Date(Date.parse(clock.nowIso()) + env.MARKETING_SEND_SECONDS * 1000).toISOString()) => {
    await refreshMarketingQuota(tenantId);
    return campaignTick(schedulerContext(tenantId), { campaignId, workerId: randomUUID(), tickSeconds: Math.max(0, Math.min(env.MARKETING_SEND_SECONDS, (Date.parse(deadlineAt) - Date.parse(clock.nowIso())) / 1000)), trigger }, {
      contactAudience: contactAudienceDeps.contactAudience, contacts: marketingContacts.contacts,
      definitions, consents: marketingConsents, campaigns, layouts, sends: campaignSends, events: emailEvents, audience,
      suppressions, unsubscribes, sesSettings, emailTransport, ses: marketingSes, credentials: marketingCredentials,
      marketingOutbox: deliveryRepos.marketingOutbox, snsInbox: deliveryRepos.snsInbox, delivery, waiter,
      htmlToText: createHtmlToText(), batchCap: env.MARKETING_BATCH_CAP,
      quotaReader, throttle: marketingThrottle, hmac: emailHmac, tenants, ids, tokens, clock,
      unsubscribeBaseUrl, outbox: emailOutbox, scheduler, runs: schedulerRuns, marketingDispatch: marketingDispatchPolicy,
      ...(production ? { silenceSmokeTenant: true } : {}),
    });
  };
  devScheduler?.setCampaignHandler(async (tenantId, campaignId) => {
    const result = await dispatchCampaign(tenantId, campaignId, 'dev');
    if (!result.ok) process.stderr.write(`[marketing] campaign tick failed: ${safeLogMessage(result.error.message)}\n`);
  });
  const maintenanceBackoff = createScheduledMaintenanceBackoff(createSesMaintenanceBackoffRepository(db));
  const dispatchScheduledMarketing = async (trigger: 'cron' | 'dev' | 'manual') => {
    const failures = createMarketingTickFailures(logger);
    const now = clock.nowIso();
    const deadlineAt = new Date(Date.parse(now) + env.MARKETING_WORKER_SECONDS * 1000).toISOString();
    const inboxDeadline = new Date(Math.min(Date.parse(deadlineAt), Date.parse(now) + 5000)).toISOString();
    for (const tenantId of await deliveryRepos.snsInbox.listTenantIds()) {
      if (clock.nowIso() >= inboxDeadline) break;
      const inbox = await processMarketingSnsInbox(snsWebhookContext(tenantId),
        { workerId: randomUUID(), deadlineAt: inboxDeadline, maxEvents: 100 },
        { ...deliveryRepos, delivery, clock, ids, hmac: emailHmac, sns, credentials: marketingCredentials });
      if (!inbox.ok) failures.tenant(tenantId, 'sns-inbox', inbox.error);
    }
    const marketing = await runScheduledMarketingJobs({
      now,
      ...(env.MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS === undefined ? {} : {
        engagementOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_ENGAGEMENT_EVENTS_DAYS),
      }),
      pendingOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_PENDING_CONSENTS_DAYS),
      renderedBodiesOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_RENDERED_BODIES_DAYS),
      rawSnsInboxOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_RAW_SNS_INBOX_DAYS),
      schedulerRunsOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_SCHEDULER_RUNS_DAYS),
      schedulerIdleRunsOlderThan: marketingRetentionCutoff(now, env.MARKETING_RETENTION_SCHEDULER_IDLE_RUNS_DAYS),
      sesIdentityRefreshIntervalMs: SES_IDENTITY_REFRESH_INTERVAL_MS,
      shouldContinue: () => Date.parse(clock.nowIso()) + 1000 < Date.parse(deadlineAt),
      maintenanceIntervalMs: 30 * 60 * 1000,
      trigger,
    }, {
      jobs: marketingJobs,
      runs: schedulerRuns,
      ids,
      clock,
      logger,
      dispatchCampaign: (tenantId, campaignId) => dispatchCampaign(tenantId, campaignId, trigger, deadlineAt),
      runRetention: (tenantId, input) => runMarketingRetentionJobs(schedulerContext(tenantId), input, {
        definitions, consents: marketingConsents, sends: campaignSends, events: emailEvents, idempotency, clock, marketingOutbox: deliveryRepos.marketingOutbox, snsInbox: deliveryRepos.snsInbox,
      }),
      refreshIdentity: (tenantId) =>
        refreshSesIdentity(
          schedulerContext(tenantId),
          {
            settings: sesSettings,
            emailTransport,
            credentials: tenantMarketingCredentials,
            controlPlane: sesOnboardingControlPlane,
            clock,
            webhookBaseUrl: sesWebhookBaseUrl,
            logger,
          },
        ),
      runReputationAlerts: (tenantId) =>
        runReputationAlerts(
          schedulerContext(tenantId),
          {
            events: emailEvents,
            settings: sesSettings,
            tenants,
            tenantAccess,
            emailOutbox,
            ids,
            clock,
            dashboardUrl: surfaceLinks.marketingDashboardUrl,
            dispatchEmail,
          },
        ),
      maintenanceBackoff,
    });
    if (!marketing.ok) failures.platform(marketing.error);
    for (const tenantId of await deliveryRepos.marketingOutbox.listTenantIds({ uncertainBefore: uncertainCutoff(clock.nowIso(), marketingDispatchPolicy) })) {
      if (Date.parse(clock.nowIso()) + 1000 >= Date.parse(deadlineAt)) break;
      await refreshMarketingQuota(tenantId);
      const dispatched = await dispatchMarketingOutbox(schedulerContext(tenantId),
        { workerId: randomUUID(), deadlineAt, maxSends: env.MARKETING_BATCH_CAP, policy: marketingDispatchPolicy }, {
          ...deliveryRepos, contacts: marketingContacts.contacts, delivery, clock, ids, waiter, definitions, consents: marketingConsents, hmac: emailHmac, credentials: marketingCredentials, throttle: marketingThrottle, ses: marketingSes,
        });
      failures.outbox(tenantId, dispatched);
    }
    const purged = env.CONSENT_EVIDENCE_PURGE_ENABLED && clock.nowIso() < deadlineAt
      ? await purgeExpiredConsentEvidence(
          {
            trigger,
            minIntervalMs: CONSENT_EVIDENCE_PURGE_INTERVAL_MS,
            batchSize: CONSENT_EVIDENCE_PURGE_BATCH_SIZE,
            timeBudgetMs: Math.min(CONSENT_EVIDENCE_PURGE_TIME_BUDGET_MS, Math.max(1, Date.parse(deadlineAt) - Date.parse(clock.nowIso()))),
          },
          { retention: consentEvidenceRetention, runs: schedulerRuns, ids, clock },
        )
      : ok({ purged: 0, tenantsProcessed: 0 });
    for (const tenantId of await deps.telemetryTenantDirectory.listTenantIds()) {
      if (Date.parse(clock.nowIso()) + 5000 >= Date.parse(deadlineAt)) break;
      await drainTelemetry(tenantId, { ...telemetryStore, random: Math.random, deadlineAt });
    }
    const sweptViews = clock.nowIso() < deadlineAt ? await sweepLapsedImpersonations({ impersonations, ids, clock }) : ok(undefined);
    const platformFailure = failures.firstPlatformFailure();
    if (platformFailure !== null) return err(platformFailure);
    if (!marketing.ok) return marketing;
    if (!purged.ok) return purged;
    if (!sweptViews.ok) return sweptViews;
    const tenantErrors = [...marketing.value.tenantErrors ?? [], ...failures.tenantErrors()];
    return ok({ ...marketing.value, ...(tenantErrors.length === 0 ? {} : { tenantErrors }) });
  };
  const realtimeBus = createRealtimeTransport({ env, db, logger });
  const memberLink = surfaceLinks.memberUrl;
  const links: DiscussionLinkPort = {
    lessonDiscussionUrl: ({ tenantId, tenantSlug, courseId, lessonId }) =>
      memberLink(tenantId, tenantSlug, courseId === null ? '/my' : lessonPath(courseId, lessonId)),
    spaceUrl: ({ tenantId, tenantSlug, spaceId, rootPostId }) =>
      memberLink(tenantId, tenantSlug, rootPostId === undefined ? communitySpacePath(spaceId) : communityPostPath(spaceId, rootPostId)),
    conversationUrl: ({ tenantId, tenantSlug, conversationId }) =>
      memberLink(tenantId, tenantSlug, conversationPath(conversationId)),
    eventUrl: ({ tenantId, tenantSlug, spaceId, eventId }) =>
      memberLink(tenantId, tenantSlug, communityEventPath(spaceId, eventId)),
  };

  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
      : null;

  const storage = options.storage ?? createS3StorageProvider(secretResolver, {
    corsOrigin: env.APP_BASE_URL,
    allowPrivateEndpoints: env.STORAGE_ALLOW_PRIVATE_ENDPOINTS,
  });
  const quarantinedImages = createQuarantinedImageRepository(db, options.changeProposalBounds);
  const keyDownloadFiles = createKeyDownloadFileRepository(db, options.changeProposalBounds);
  const changeProposalTransaction = createChangeProposalTransaction(
    db,
    logger,
    effectiveSecretResolver,
    options.changeProposalBounds,
  );
  const tenantDomainDeps = {
    tenantDomains,
    domainEvents: tenantDomainEvents,
    provisioner: domainProvisioner,
    rateLimit: publicRateLimitBuckets,
    notifications: notificationRepository,
    tenantAccess,
    realtimeBus,
    ids,
    clock,
    storage,
    secretResolver,
    storageCorsCache,
    surfaceOrigins,
    logger,
    routing,
    customDomainTarget,
    customDomainApexARecord: env.DOMAIN_PROVISIONER_APEX_A_RECORD,
  };
  const accountAvatars = createAccountAvatarRepository(db);
  const accountAvatarTenants = createAccountAvatarTenantReader(db);
  const avatarImages = createAvatarImageProcessor(storage);

  const members = createMemberRepository(db);
  const memberEvents = createMemberEventRepository(db);
  const team = createTenantTeamRepository(db);
  const resolveSignInTenant = async (request: Request): Promise<string | null> => {
    const resolved = await resolveTenant(
      request.headers.get('host') ?? new URL(request.url).host,
      request.headers.get(TENANT_HEADER),
      { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode },
    );
    return resolved.ok ? resolved.value?.tenant.id ?? null : null;
  };
  const oidcSigning = env.OIDC_PROVIDER === 'enabled' ? env.oidcSigning : undefined;
  const authSettings = {
    secret: env.BETTER_AUTH_SECRET,
    baseUrl: env.APP_BASE_URL,
    baseDomain,
    singleTenantMode,
    secureCookies: env.SECURE_COOKIES,
    exposeMagicLinks: devEndpoints.exposeMagicLinks,
    trackRecentAuthentication: oidcSigning !== undefined,
    emailOutbox,
    emailSender: transactionalEmail,
    authSendLog: createPlatformAuthSendLog(db),
    ids,
    clock,
    dispatchEmail,
    ...(options.keepAlive === undefined ? {} : { keepAlive: options.keepAlive }),
    defaultTenantName: 'Together',
    google,
    logger,
    activateTeamInvitation: async ({ request, userId, email, occurredAt }) => {
      const resolved = await resolveTenant(
        request.headers.get('host') ?? new URL(request.url).host,
        request.headers.get(TENANT_HEADER),
        { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode },
      );
      if (!resolved.ok || resolved.value === null) return;
      const tenantId = resolved.value.tenant.id;
      await team.activateInvitation(tenantId, userId, ids.nextId(), {
        id: ids.nextId(), tenantId, kind: 'team.admin_activated',
        actorUserId: userId, actorEmail: email, subjectMemberId: null,
        reason: userId, at: occurredAt,
      });
    },
    captureSignInBinding: async (request, userId) => {
      const tenantId = await resolveSignInTenant(request);
      return tenantId === null ? null : captureMemberSignInBinding(db, tenantId, userId);
    },
    recordSignIn: async ({ request, ...signIn }) => {
      const tenantId = await resolveSignInTenant(request);
      if (tenantId !== null) await recordMemberSignIn(db, tenantId, signIn);
    },
    importGoogleAvatar: async ({ userId, sourceUrl }) => {
      const tenantIds = await accountAvatarTenants.listTenantIdsForUser(userId);
      await Promise.all(tenantIds.map((tenant) => importGoogleAvatar(
        { tenantId: tenant.id, userId, sourceUrl },
        { avatars: accountAvatars, avatarImages, ids, secretResolver, storage, logger },
      )));
    },
    isVerifiedCustomHost: verifiedCustomHostCheck(tenantDomains),
    customAccountDomainAddedAt: (host) => customAccountDomainAddedAt(host, { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode, surfaceOrigins }),
    validateSignUpConsent: async ({ request, accepted }) => {
      const resolved = await resolveTenant(
        request.headers.get('host') ?? new URL(request.url).host,
        request.headers.get(TENANT_HEADER),
        { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode },
      );
      if (!resolved.ok) return resolved;
      if (resolved.value === null) return ok({ required: false });
      return validateTermsConsent(resolved.value.tenant.id, accepted, tenants);
    },
    recordSignUpConsent: async ({ request, email: signUpEmail }) => {
      const resolved = await resolveTenant(
        request.headers.get('host') ?? new URL(request.url).host,
        request.headers.get(TENANT_HEADER),
        { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode },
      );
      if (!resolved.ok) return resolved;
      if (resolved.value === null) return ok({ recorded: false });
      return enforceTermsConsent(
        resolved.value.tenant.id,
        { accepted: true, userId: null, email: signUpEmail, source: 'register' },
        { tenants, consents, ids, clock },
      );
    },
    trustedOrigins: createTrustedOrigins({
      configuredOrigins: [
        ...selectTrustedAuthOrigins({
          appBaseUrl: env.APP_BASE_URL,
          baseDomain,
          port: env.PORT,
          singleTenantMode,
          customDomains: [],
        }),
        ...deploymentAuthOrigins,
      ],
      customDomainOrigins: (customDomains) => selectTrustedAuthOrigins({
        appBaseUrl: env.APP_BASE_URL,
        baseDomain,
        port: env.PORT,
        singleTenantMode,
        customDomains,
      }),
      hosts: { tenantDomains, tenants, baseDomain, platformHost, singleTenantMode, surfaceOrigins },
    }),
  } satisfies Parameters<typeof createAuth>[1];
  const auth = createAuth(db, authSettings);
  const shipmentTracking = createShipmentTrackingRepository(db);
  const shipxWebhookSecurity = createShipxWebhookSecurity(env.SECRETS_MASTER_KEY);

  const purchase: FurgonetkaPurchaseDeps | undefined = furgonetka === undefined || furgonetkaProvider === undefined ? undefined : {
    settings: furgonetka, provider: furgonetkaProvider, orderDetails: orderRepository, clock,
    signer: createFurgonetkaQuoteSigner(env.SECRETS_MASTER_KEY), shipments: createFurgonetkaShipmentRepository(db),
    tenants, tracking: shipmentTracking, ids,
    ship: { surfaceOrigins, tenants, members, ids, clock, dispatchEmail, orderDetails: orderRepository, fulfilment: createOrderFulfilmentRepository(db) },
  };
  const furgonetkaFulfilment = purchase === undefined ? {} : {
    furgonetkaPurchase: purchase,
    ...(env.PAYMENT_PROVIDER === 'fake' ? { furgonetkaFakePurchase: purchase } : {}),
    furgonetkaWebhook: {
      repository: createFurgonetkaTrackingRepository(db, logger), purchase, limiter: { buckets: publicRateLimitBuckets, clock }, webhookOrigin: providerWebhookOrigin,
    },
  };

  const signInClients = createSignInClientRepository(db, baseDomain, [
    new URL(env.APP_BASE_URL).hostname, env.APP_CUSTOM_DOMAIN_TARGET,
  ]);
  const oidcOrigin = platformHost === null ? new URL(env.APP_BASE_URL).origin : `https://${platformHost}`;
  const oauth2: OAuth2RouteDeps | undefined = oidcSigning === undefined ? undefined : {
    issuer: `${oidcOrigin}${OAUTH2_ISSUER_PATH}`,
    repository: createOAuth2Repository(db, clock, createTenantAccessReader),
    allowedHosts: env.SIGN_IN_CLIENT_HOSTS,
    clock, crypto: createOAuth2Crypto(), signing: oidcSigning,
  };
  const deps: AppDeps = {
    ...(oauth2 === undefined ? {} : { oauth2 }),
    ...(options.trackBackgroundWork === undefined ? {} : { trackBackgroundWork: options.trackBackgroundWork }),
    renderQrPng,
    telemetryTenantDirectory: createTelemetryTenantDirectory(db),
    telemetry: { recordAppError },
    auth,
    authPort: createAuthPort(auth),
    products: createProductRepository(db),
    productDrafts: createProductDraftRepository(db),
    courses: createCourseRepository(db),
    modules: createCourseModuleRepository(db),
    lessons: createCourseLessonRepository(db),
    redirects: createTenantRedirectRepository(db),
    attachments: createLessonAttachmentRepository(db),
    downloadAssets: createProductDownloadAssetRepository(db),
    downloadCopies: createDownloadCopyRepository(db),
    downloadCopyOrders: createDownloadCopyOrderReader(db),
    downloadCopyCrypto: createDownloadCopyCrypto(),
    downloadPersonaliser: createDownloadPersonaliser(),
    personalisationMaxBytes: env.PERSONALISATION_MAX_BYTES,
    personalisationSlots: createPersonalisationSlots(),
    entityVersions: createEntityVersionRepository(db),
    lessonEditions: createLessonEditionRepository(db),
    lessonEditionTransaction: createLessonEditionTransaction(db),
    courseWrites: createCourseWriteTransaction(db),
    userDisplays: createUserDisplayReader(db),
    avatarSources: createAvatarSourceReader(db),
    accountAvatars,
    accountAvatarTenants,
    avatarImages,
    members,
    memberEvents,
    memberErasure: createMemberErasureRepository(db, emailHmac),
    erasureRequests: createMemberErasureRequestRepository(db),
    emailHmac,
    posts: createPostRepository(db),
    reports: createPostReportRepository(db),
    threadSubscriptions: createThreadSubscriptionRepository(db),
    spaces: createSpaceRepository(db),
    reactions: createPostReactionRepository(db),
    spaceSubscriptions: createSpaceSubscriptionRepository(db),
    spaceSeen: createSpaceSeenRepository(db),
    events: createSpaceEventRepository(db),
    eventRsvps: createSpaceEventRsvpRepository(db),
    dmConversations: createDmConversationRepository(db),
    dmMessages: createDmMessageRepository(db),
    dmConversationStates: createDmConversationStateRepository(db),
    dmReports: createDmReportRepository(db),
    memberBlocks: createMemberBlockRepository(db),
    notifications: notificationRepository,
    fanoutJobs: createNotificationFanoutJobRepository(db),
    fanoutBatches: createNotificationFanoutBatchRepository(db),
    dispatchNotificationFanout,
    notificationChannels: [
      createInAppNotificationChannel(realtimeBus),
      ...(env.NOTIFY_EMAIL ? [createEmailNotificationChannel(emailOutbox, clock, dispatchEmail)] : []),
    ],
    realtimeBus,
    links,
    progress: createMemberCourseProgressRepository(db),
    grants: createProductGrantRepository(db),
    prices: createProductPriceRepository(db),
    orders: orderRepository,
    consumerSales: createConsumerSalesRepository(db),
    orderDetails: orderRepository,
    billingLookup: {
      register: !isLocalDevelopmentEnvironment(env) && env.NODE_ENV !== 'test' && env.PAYMENT_PROVIDER !== 'fake'
        ? createVatRegister() : createFakeVatRegister(),
      buckets: publicRateLimitBuckets,
      clock,
    },
    orderRefundJobs: createOrderRefundJobRepository(db),
    freeCheckoutFulfilments,
    orderStaffRefunds: createOrderStaffRefundRepository(db),
    subscriptionCancellations: createSubscriptionCancellationRepository(db, visualDatabaseTime === undefined ? undefined : async () => visualDatabaseTime),
    subscriptionCancellationCredentials: createSubscriptionCancellationCredentials(createStripeWebhookSourcePort(db), secretCrypto),
    orderVerification: createOrderVerificationRepository(db),
    metaCapi: { repository: createMetaCapiRepository(db, metaCapiReaders, (tenantId) => surfaceLink(tenantId, 'checkout'), logger), tenants, clock, hash: contentHash, logger,
      secrets: secretResolver, gateway: createMetaCapiGateway(), directory: createTenantDirectory(db, production) },
    orderFulfilment: createOrderFulfilmentRepository(db),
    orderPersonalizations: createOrderPersonalizationRepository(db),
    orderDeliveries: createOrderDeliveryRepository(db),
    buyerTimeline: createBuyerTimelineRepository(db),
    buyerConversations: createBuyerConversationRepository(db),
    orderChangeFeed: { changes: createOrderChangeRepository(db), orders: orderRepository },
    ...(furgonetka === undefined ? {} : {
      furgonetka,
      ...furgonetkaFulfilment,
      furgonetkaCheckout: createFurgonetkaCheckoutDirectory(furgonetka, { buckets: lookupBudgetSpentOnError(publicRateLimitBuckets, logger), clock }),
    }),

    shipxIntegration: {
      shipx: { real: env.PAYMENT_PROVIDER === 'stripe' ? createShipxHttpClient() : null, fake: createFakeShipxClient() },
      shipxShipments: createShipxShipmentRepository(db),
      shipxSettings: createShipxSettingsRepository(db),
      shipxConfig: createEffectiveTenantConfigReader(db),
      secretCrypto,
      shipxSender: createShipxSenderStore(db),
      wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
      tracking: shipmentTracking,
      dispatchCarrier: (tenantId, input) => shipOrderFromCarrier(tenantId, input, {
        surfaceOrigins, tenants, members, ids, clock, dispatchEmail,
        orderDetails: orderRepository, fulfilment: createOrderFulfilmentRepository(db), tenantLookup: tenants, tracking: shipmentTracking,
      }),
    },
    shipxWebhook: {
      orderDetails: orderRepository,
      shipxShipments: createShipxShipmentRepository(db),
      shipxConfig: createEffectiveTenantConfigReader(db),
      secretCrypto,
      shipx: { real: env.PAYMENT_PROVIDER === 'stripe' ? createShipxHttpClient() : null, fake: createFakeShipxClient() },
      clock,
      tracking: shipmentTracking,
      studioOrigin: (tenantId: string) => surfaceLink(tenantId, 'studio'),
      webhookOrigin: providerWebhookOrigin,
      dispatchCarrier: (tenantId, input) => shipOrderFromCarrier(tenantId, input, {
        surfaceOrigins, tenants, members, ids, clock, dispatchEmail,
        orderDetails: orderRepository, fulfilment: createOrderFulfilmentRepository(db), tenantLookup: tenants, tracking: shipmentTracking,
      }),
      limiter: { buckets: publicRateLimitBuckets, clock },
      signer: shipxWebhookSecurity,
      hashCapability: shipxWebhookSecurity.hashCapability,
      randomState: () => randomBytes(32).toString('base64url'),
      verifySignature: shipxWebhookSecurity.verifySignature,
    },
    pickupPoints: withPickupPointLookupBudget(
      wiresRealPickupPointDirectory(env) ? createInpostPointsDirectory() : createFakePickupPointDirectory(),
      { buckets: lookupBudgetSpentOnError(publicRateLimitBuckets, logger), clock, window: publicRateLimitPolicies.parcelLockerLookupsGlobal },
    ),
    paymentRefunds: createPaymentRefundRepository(db),
    subscriptions: createMemberSubscriptionRepository(db),
    stripeWebhookOwnership: createStripeWebhookOwnershipReader(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
    paymentEventRejections: createPaymentEventRejectionRepository(db),
    listLayouts: createStaffListLayoutRepository(db),
    pushDevices,
    pushSender,
    purchases: createPurchaseRepository(db),
    tenantApiKeys: createTenantApiKeyRepository(db),
    impersonations,
    auditEvents,
    organizations: createOrganizationRepository(db),
    organizationMembers,
    organizationAudit: createOrganizationAuditRepository(db),
    organizationWorkspaces: createOrganizationWorkspaceRepository(db),
    organizationSecrets: createOrganizationSecretRepository(db),
    organizationStripe: createOrganizationStripeRepository(db),
    organizationStripeWebhook: createOrganizationStripeWebhookReader(db),
    workspacePaymentSources: createWorkspacePaymentSourceRepository(db),
    workspaceEmailSources: createWorkspaceEmailSourceRepository(db),
    workspaceInvoicingSources: createWorkspaceInvoicingSourceRepository(db),
    workspaceShippingSources: createWorkspaceShippingSourceRepository(db, secretCrypto),
    workspaceFurgonetkaSources: createWorkspaceFurgonetkaSourceRepository(db, secretCrypto, clock),
    workspaceStorageSources: createWorkspaceStorageSourceRepository(db, secretCrypto),
    organizationStorage: createOrganizationStorageRepository(db, secretCrypto),
    tenantConfigSources: createTenantConfigSourceRepository(db),
    configSources,
    team,
    impersonationTokens: createImpersonationTokenCodec(env.BETTER_AUTH_SECRET),
    secureCookies: env.SECURE_COOKIES,
    importAuditEvents: createImportAuditEventRepository(db),
    shopManagementKeyEvents: createShopManagementKeyEventRepository(db),
    shopManagementKeys: createShopManagementKeyRepository(db),
    signInClients,
    signInClientActivation: {
      providerEnabled: oauth2 !== undefined,
      signInClientActivation: signInClients,
      signInClientHosts: env.SIGN_IN_CLIENT_HOSTS,
      hostControlResolver: createHostControlDns(),
      hostChallengeCrypto: createOAuth2Crypto(),
      clock, ids,
      ownerEmails: parsePlatformOwnerEmails(env.PLATFORM_OWNER_EMAILS),
      environment: env.APP_ENV ?? env.NODE_ENV ?? 'development',
      attestationEnabled: env.OIDC_HOST_ATTESTATION === 'enabled',
      selfApprovalClientIds: env.OIDC_SELF_APPROVAL_CLIENT_IDS,
    },
    sessionAuthentication: createSessionAuthenticationReader(auth, clock),
    signInClientHosts: env.SIGN_IN_CLIENT_HOSTS,
    signInClientCrypto: createSignInClientCrypto(),
    purchaseSmoke: createPurchaseSmokeRepository(db),
    purchaseSmokeTransaction: createPurchaseSmokeTransaction(db, { payment, secretCrypto, ids, clock }),
    stripeElementsEnabled: env.STRIPE_ELEMENTS_ENABLED,
    shopManagementKeyRateLimits: createShopManagementKeyRateLimitRepository(db),
    applicationKeys: createApplicationKeyRepository(db),
    applicationKeyRateLimits: createApplicationKeyRateLimitRepository(db),
    entitlementSubjects: createEntitlementSubjectReader(db),
    changeProposals: createChangeProposalRepository(db, options.changeProposalBounds),
    changeProposalEvents: createChangeProposalEventRepository(db),
    changeProposalGroups: createChangeProposalGroupRepository(db, options.changeProposalBounds),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(db, options.changeProposalBounds),
    changeProposalPeople: createChangeProposalPeopleReader(db),
    changeProposalTransaction,
    quarantinedImages,
    keyDownloadFiles,
    keyDownloadAttach: createKeyDownloadAttachRepository(db),
    shopCourseCatalog: createShopCourseCatalogReader(db),
    shopCouponCatalog: createShopCouponCatalogReader(db),
    importContent: createImportContentRepository(db),
    importUsersReader,
    importUsers,
    contentHash,
    activityReports: createActivityReportRepository(db),
    apiKeyRateLimits: createApiKeyRateLimitRepository(db),
    importDailyMemberRecordLimit: env.IMPORT_DAILY_MEMBER_RECORD_LIMIT,
    importHourlyValidationRecordLimit: env.IMPORT_HOURLY_VALIDATION_RECORD_LIMIT,
    importDailyRecordLimit: env.IMPORT_DAILY_RECORD_LIMIT,
    rateLimitBuckets: publicRateLimitBuckets,
    publicRateLimitPolicies,
    m2mTransactionalRateLimits: {
      perMinute: env.M2M_TRANSACTIONAL_EMAIL_RATE_PER_MINUTE,
      perDay: env.M2M_TRANSACTIONAL_EMAIL_RATE_PER_DAY,
    },
    apiKeyCrypto: createApiKeyCrypto(),
    tenantSecrets,
    secretCrypto,
    telemetryStore,
    secretResolver,
    paymentSource: createPaymentSourceReader(db, secretCrypto),
    payment,
    checkoutConsentCaptures: createCheckoutConsentCaptureRepository(db),
    invoices: invoiceRepository,
    invoicing,
    ksef: {
      environment: env.KSEF_ENVIRONMENT,
      credentials: ksefCredentials,
      numbers: ksefNumbers,
      artifacts: fiscalArtifacts,
      hash: contentHash,
      validator: fa3Validator,
      pdf: ksefPdf,
      client: ksefClient,
      jobs: ksefJobs,
      dispatchSecret: env.CRON_SECRET ?? env.MARKETING_TICK_SECRET,
      dispatch: dispatchKsef,
    },
    crossBorder,
    coupons: createCouponRepository(db),
    couponRedemptions: createCouponRedemptionRepository(db),
    couponCheckoutSessions: createCouponCheckoutSessionRepository(db),
    priceHistory: createProductPriceHistoryRepository(db),
    couponStats: createCouponStatsRepository(db),
    videoLibrary: createBunnyVideoLibrary(),
    bunnyTokenSigner: createBunnyTokenSigner(),
    playbackTokenTtlSeconds: env.PLAYBACK_TOKEN_TTL_SECONDS,
    storage,
    storageCorsCache,
    email,
    emailSender: transactionalEmail,
    emailTransports,
    emailTransport,
    emailOutbox,
    enrollmentTransaction: createEnrollmentTransactionPort(db),
    memberCreation: createMemberCreationTransaction(db, (tx) => ({
      ensureUser: (email) => createAuthPort(createAuth(tx, authSettings), (create) => tx.transaction(() => create())).ensureUser(email),
    })),
    memberEmailReassignment: createMemberEmailReassignmentTransaction(db, (tx) => ({
      ensureUser: (email) => createAuthPort(createAuth(tx, authSettings), (create) => tx.transaction(() => create())).ensureUser(email),
    })),
    subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(db),
    paymentTransaction: createPaymentTransactionPort(db),
    stripeWebhookSource: createStripeWebhookSourcePort(db),
    consentTokens: { nextToken: () => randomUUID().replaceAll('-', '') },
    dispatchEmails,
    drainNotificationFanout: async () => drainNotificationFanoutJobs(deps),
    dispatchAutoInvoices,
    dispatchOrderRefundJobs: runOrderRefundDispatch,
    dispatchFreeCheckoutFulfilments: async (dispatchOptions) => dispatchFreeCheckoutFulfilments({
      freeCheckoutFulfilments,
      stock: deps.stock,
      tenants,
      clock,
      logger,
      fulfil: (tenant, event) => fulfillStripeWebhook(tenant, event, { ...deps, exposeMagicLinks: devEndpoints.exposeMagicLinks }, 'simulated'),
    }, dispatchOptions),
    dispatchOrderRefunds,
    notifyOrderPaid,
    dispatchEmail,
    emailDispatchSecret: env.EMAIL_DISPATCH_SECRET,
    emailDispatchCronSecret: env.CRON_SECRET ?? env.EMAIL_DISPATCH_SECRET,
    autoInvoiceDispatchSecret: env.CRON_SECRET ?? env.EMAIL_DISPATCH_SECRET,
    domainCheckSecret: env.CRON_SECRET ?? env.EMAIL_DISPATCH_SECRET,
    ...(domainProvisioner.provider === 'dns' && env.DOMAIN_CHECK_SECRET !== undefined
      ? { domainRoutingCheckSecret: env.DOMAIN_CHECK_SECRET } : {}),
    operatorSecret: selectOperatorSecret(env),
    secretFingerprintReadSecret: selectSecretFingerprintReadSecret(env, process.env, selectOperatorSecret(env)),
    secretFingerprints: secretFingerprintsOf(env, process.env),
    ...(smokeTenantReseed === undefined ? {} : { smokeTenantReseed }),
    sanitizeStagingSecrets,
    erasureBackfill: {
      repository: createErasedAddressBackfillRepository(db),
      cursorCodec: createBackfillCursorCodec(env.SECRETS_MASTER_KEY), hmac: emailHmac,
      clock, ids, platformAudit: createPlatformAuditRepository(db),
      environment: env.APP_ENV ?? env.NODE_ENV ?? 'development',
    },
    checkTenantDomains: () => runScheduledDomainChecks({
      ...tenantDomainDeps, studioReachability: createStudioReachabilityRepository(db),
    }),
    devEmails: createDevEmailReader(db),
    devMagicLinks: createDevMagicLinkReader(db),
    ...(devSinkPurge === undefined ? {} : { devSinkPurge }),
    tenantDomains,
    surfaceAssignments,
    surfaceOrigins,
    tenantDomainEvents,
    domainProvisioner,
    tenants,
    tenantDirectory: createTenantDirectory(db, production),
    certificateAdmission: {
      domains: createTenantDomainRepository(admissionDb),
      tenants: createTenantRepository(admissionDb),
      buckets: createPublicRateLimitRepository(admissionDb),
      directory: createCertificateAdmissionDirectory(admissionDb),
    },
    consents,
    onboardingState: createOnboardingStateRepository(db),
    tenantAccess,
    signInTelemetrySecret: env.BETTER_AUTH_SECRET,
    accountSecurity,
    accountIdentities: createAccountIdentityReader(db),
    accountEmailChange: {
      auth: createAccountEmailChangeAuthPort(auth),
      requests: createAccountEmailChangeRepository(db),
      tokens: createEmailChangeTokenCodec(),
    },
    checkoutTestTokens: createCheckoutTestTokenRepository(db),
    checkoutTestTokenCodec: createCheckoutTestTokenCodec(),
    health: createHealthPort(db),
    ksefValidatorHealth: getFa3ValidatorHealth,
    appVersion: APP_VERSION,
    commitSha: env.APP_COMMIT_SHA ?? 'unknown',
    deploymentIdentity: selectDeploymentIdentity(env),
    databaseIdentity: databaseIdentityFingerprint(env.DATABASE_URL),
    tenantCreationMode,
    shopManagementKeysSwitch: env.SHOP_MANAGEMENT_KEYS,
    ids,
    clock,
    logger,
    baseDomain,
    platformHost,
    singleTenantMode,
    appBaseUrl: env.APP_BASE_URL,
    deploymentAuthOrigins,
    ...(isLocalDevelopmentEnvironment(env) && new URL(env.APP_BASE_URL).origin === 'http://localhost:48730'
      ? { developmentWebOrigin: 'http://localhost:48731' } : {}),
    ...(isLocalDevelopmentEnvironment(env) && isLocalHostname(baseDomain)
      ? { developmentCustomDomainPort: env.PORT } : {}),
    customDomainTarget,
    customDomainApexARecord: env.DOMAIN_PROVISIONER_APEX_A_RECORD,
    devEndpoints,
    ...(platformReset === undefined ? {} : { platformReset }),
    authConfig: { googleEnabled: google !== null, googleClientId: google?.clientId ?? null },
    authTrustedProxyHeader: selectAuthTrustedProxyHeader(env),
    internalRoutesProxyHeader: selectInternalRoutesProxyHeader(env),
    marketingContacts,
    surveys: { surveys: createSurveyRepository(db), clock, ids, tokens },
    builtinStorefront: env.BUILTIN_STOREFRONT,
    storefrontDocuments: storefrontDocumentRenderer({
      courses: createCourseRepository(db), lessons: createCourseLessonRepository(db), products: createProductRepository(db),
      prices: createProductPriceRepository(db), tenants, stock, storage, secretResolver,
      salesLinks: createSalesLinkRepository(db), clock, ids,
    }),
    salesLinkManagement: { salesLinks: createSalesLinkRepository(db), products: createProductRepository(db), prices: createProductPriceRepository(db), tenants, clock, ids, stock },
    salesLinks: createSalesLinkRepository(db),
    checkoutSnapshots: createCheckoutSnapshotRepository(db),
    checkoutInlineAttempts: createCheckoutInlineAttemptRepository(db),
    stock,
    releaseExpiredStockReservations: () => releaseExpiredStockReservations({ stock, clock, logger }),
    sweepQuarantinedImages: throttledSweep(clock, (tick) =>
      sweepQuarantinedImages({ quarantinedImages, changeProposalTransaction, storage, secretResolver, logger, clock, ...tick })),
    sweepKeyDownloadFiles: throttledSweep(clock, (tick) => sweepKeyDownloadFiles({ keyDownloadFiles, storage, secretResolver, logger, clock, ...tick })),
    marketingSignup: { forms: createMarketingSignupFormRepository(db, directoryDeps), transaction: createMarketingSignupTransaction(db, directoryDeps), clock, ids, tokens, hmac: emailHmac, dispatchEmail },
    marketingDirectoryJobs: createMarketingDirectoryJobs(db),
    marketingImportCronSecret: env.CRON_SECRET,
    marketing: {
      emailTransport,
      confirmationTransaction: createMarketingSignupTransaction(db, directoryDeps),
      contactAudienceDeps,
      marketingOutbox: deliveryRepos.marketingOutbox, snsInbox: deliveryRepos.snsInbox, delivery, waiter,
      htmlToText: createHtmlToText(),
      runs: schedulerRuns,
      definitions,
      events: emailEvents,
      emailSends,
      marketingConsents,
      confirmations,
      campaigns,
      layouts,
      campaignSends,
      audience,
      suppressions,
      unsubscribes,
      sesSettings,
      snsDeliveries,
      platformTransactionalPool,
      documents,
      idempotency,
      marketingSes,
      marketingCredentials,
      quotaReader,
      uncertainPolicy: {
        expiryMinutes: env.MARKETING_UNCERTAIN_EXPIRY_MINUTES,
        quarantineMinutes: env.MARKETING_UNCERTAIN_RETRY_QUARANTINE_MINUTES,
      },
      sesOnboarding: {
        controlPlane: sesOnboardingControlPlane,
        credentials: tenantMarketingCredentials,
      },
      throttle: marketingThrottle,
      hmac: emailHmac,
      sns,
      scheduler,
      tickSecret: env.MARKETING_TICK_SECRET,
      cronSecret: env.CRON_SECRET ?? env.MARKETING_TICK_SECRET,
      dispatchCampaign,
      dispatchScheduledMarketing,
    },
  };
  const close = async (): Promise<void> => {
    if ('close' in realtimeBus) await realtimeBus.close();
    if (admissionDb !== db) await closeDb(admissionDb);
    if (options.db === undefined) await closeDb(db);
  };
  return Object.assign(deps, { close });
};
