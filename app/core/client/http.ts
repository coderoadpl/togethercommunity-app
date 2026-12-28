import type { CancellationSelection } from '#core/domain/index.js';
import {
  subscriptionCancellationContracts,
  signInClientCredentialSchema,
  signInClientDisableOutputSchema,
  signInClientPageSchema,
  type CreateSignInClientInput,
  type ListSignInClientsInput,
  type RotateSignInClientSecretInput,
} from '#core/contract/index.js';
import { PURCHASE_SMOKE_ROUTES, purchaseSmokeContracts } from '#core/contract/index.js';
import type { BillingData, PurchaseSmokeStart } from '#core/domain/index.js';
import type { EmailSendPersonContext, EntitlementCheckInput, Language, OrderChangeFeed, StripeMode } from '#core/domain/index.js';
import {
  apiKeysApplicationCreateOutputSchema,
  apiKeysApplicationListOutputSchema,
  type ApiKeysApplicationListQuery,
  apiKeysApplicationRevokeOutputSchema,
  entitlementContracts,
  type ApiKeysApplicationCreateInput,
} from '#core/contract/index.js';
import { metaCapiStateSchema, metaCapiEventsOutputSchema, metaCapiConsentsOutputSchema, type MetaCapiDecisionInput } from '#core/contract/index.js';
import { tenantTeamOutputSchema, tenantTeamMutationOutputSchema, tenantTeamInvitationOutputSchema } from '#core/contract/index.js';
import { SALES_LINK_VARIANT_PARAM, type AddTenantAdminInput, type RemoveTenantAdminInput } from '#core/domain/index.js';
import { emailSourceErrorDetailsSchema, invoicingSourceErrorDetailsSchema, organizationStripeErrorDetailsSchema, paymentSourceErrorDetailsSchema, type StripeProbePermissionsInput } from '#core/domain/index.js';
import { CONSUMER_SALES_REPORT_VERSION, CONSUMER_SALES_VERSION_HEADER, consumerSalesSummarySchema, consumerSalesUpdateError } from '#core/contract/index.js';
import { memberAccessTransferredSchema, memberEmailChangedSchema, type MemberEmailReassignmentInput } from '#core/contract/index.js';
import type { ConsumerSalesQuery } from '#core/domain/index.js';
import type { SurfaceAssignmentClearInput, SurfaceAssignmentSetInput } from '#core/domain/surface-domain.js';
import { telemetryStoreOutputSchema } from '#core/contract/index.js';
import { operatorTenantReadinessSchema, provisionTenantOutputSchema, secretFingerprintsOutputSchema, type ProvisionTenantInput } from '#core/contract/index.js';
import { erasureBackfillChunkSchema, type ErasureBackfillInput } from '#core/contract/index.js';
import {
  operatorCreateOrganizationOutputSchema,
  operatorOrganizationLimitsOutputSchema,
  organizationStripeConfigureOutputSchema,
  organizationStripeStatusSchema,
  organizationStripeRemoveOutputSchema,
  paymentSourceChangeSchema,
  shippingSourceChangeSchema,
  furgonetkaSourceChangeSchema,
  organizationStorageConfigureOutputSchema,
  organizationStorageProbeOutputSchema,
  organizationStorageStatusSchema,
  storageSourceChangeSchema,
  workspaceStorageSourceStatusSchema,
  workspacePaymentSourcesSchema,
  emailSourceChangeSchema,
  workspaceEmailSourceSchema,
  invoicingSourceChangeSchema,
  workspaceInvoicingSourceSchema,
  type OrganizationWorkspaceInvoicingSourceInput,
  type WorkspaceInvoicingSourceInput,
  type OrganizationStripeConfigureInput,
  type OrganizationWorkspacePaymentSourceInput,
  type OrganizationWorkspaceShippingSourceInput,
  type OrganizationWorkspaceFurgonetkaSourceInput,
  type OrganizationStorageConfigurationInput,
  type OrganizationStorageConfigureInput,
  type OrganizationWorkspaceStorageSourceInput,
  type WorkspaceStorageSourceInput,
  type WorkspacePaymentSourceInput,
  type OrganizationWorkspaceEmailSourceInput,
  type WorkspaceEmailSourceInput,
  type WorkspaceShippingSourceInput,
  type WorkspaceFurgonetkaSourceInput,
  organizationAuditEventsOutputSchema,
  organizationListOutputSchema,
  organizationMemberChangeOutputSchema,
  organizationMembersOutputSchema,
  organizationOutputSchema,
  organizationSecretDeleteOutputSchema,
  organizationSecretSetOutputSchema,
  organizationSecretsOutputSchema,
  organizationUpdateOutputSchema,
  organizationWorkspaceChangeOutputSchema,
  organizationWorkspaceSourcesOutputSchema,
  organizationWorkspacesOutputSchema,
  type CreateOrganizationInput,
  type OrganizationLimits,
  type OrganizationMemberInput,
  type OrganizationMemberSelection,
  type OrganizationSecretKey,
  type OrganizationWorkspaceSelection,
  type SetOrganizationSecretInput,
  type UpdateOrganizationInput,
} from '#core/contract/index.js';
import { activitySummarySchema, memberActivitySchema, type activitySummaryQuerySchema, type memberActivityQuerySchema } from '#core/contract/index.js';
import { adoptStripeSubscriptionOutputSchema, listStripeSubscriptionsOutputSchema } from '#core/contract/index.js';
import { API_KEY_HEADER, SHOP_CATALOG_ROUTES, SHOP_ORDER_ROUTES, shopCatalogContracts, shopOrderContracts, TENANT_HEADER } from '#core/contract/index.js';
import { SHOP_ASSETS_ROUTES, shopAssetsContracts } from '#core/contract/index.js';
import { SHOP_DOWNLOAD_ROUTES, shopDownloadContracts } from '#core/contract/index.js';
import { SHOP_SETTINGS_ROUTES, shopSettingsContracts } from '#core/contract/index.js';
import { FURGONETKA_LABEL_MIME_TYPES, furgonetkaContracts, furgonetkaOrderContracts, organizationFurgonetkaContracts } from '#core/contract/furgonetka.js';
import { SHOP_INTEGRATION_ROUTES, shopIntegrationContracts } from '#core/contract/index.js';
import { SHOP_COUPON_ROUTES, SHOP_COURSE_ROUTES, shopCouponContracts, shopCourseContracts } from '#core/contract/index.js';
import type { ShopCoupon, ShopCouponListQuery, ShopCourseCatalogListQuery } from '#core/domain/index.js';
import {
  changeProposalApproveOutputSchema,
  changeProposalGroupOutputSchema,
  changeProposalRejectOutputSchema,
  changeProposalFileOutputSchema,
  changeProposalShowOutputSchema,
  changeProposalSummaryOutputSchema,
  changeProposalsListOutputSchema,
  PROPOSAL_GROUP_HEADER,
  proposableOutputSchema,
  SHOP_PROPOSAL_ROUTES,
  shopProposalContracts,
  type ChangeProposalGroupApproveInput,
  type ChangeProposalGroupCreateInput,
  type ChangeProposalListQueryInput,
  type ChangeProposalProposedOutput,
  type ChangeProposalRejectInput,
} from '#core/contract/index.js';
import type { ShopSettingsPatch } from '#core/domain/index.js';
import type { AdoptStripeSubscriptionInput, ListStripeSubscriptionsInput } from '#core/domain/index.js';
import type { MarketingCampaignAudienceInput } from '#core/contract/index.js';
import { marketingSnsInboxOutputSchema, marketingSnsRetryOutputSchema, marketingWorkerOutputSchema } from '#core/contract/index.js';
import { type z } from 'zod';

import {
  lessonEditionsOutputSchema, lessonEditionOutputSchema, lessonEditionUnmarkOutputSchema, type MarkLessonEditionInput, type UnmarkLessonEditionInput,
  API_ROUTES,
  productDeleteOutputSchema,
  marketingDirectoryContracts,
  marketingSignupContracts,
  surveyContracts,
  LIST_LAYOUT_EXPECTED_USER_HEADER,
  listLayoutContracts,
  salesLinkContracts,
  orderVerificationContracts,
  orderFulfilmentContracts,
  staffRefundContracts,
  orderChangeContracts,
  type buyerNoteInputSchema,
  buyerNoteOutputSchema,
  buyerTimelineOutputSchema,
  shipxContracts,
  looseEnvelopeSchema,
  apiKeyCreateOutputSchema,
  apiKeyImportAuditOutputSchema,
  apiKeyRevokeOutputSchema,
  apiKeysListOutputSchema,
  apiKeysShopManagementCreateOutputSchema,
  apiKeysShopManagementEventsOutputSchema,
  apiKeysShopManagementListOutputSchema,
  apiKeysShopManagementPurgeOutputSchema,
  apiKeysShopManagementRevokeOutputSchema,
  type ApiKeysShopManagementCreateInput,
  type ApiKeysShopManagementEventsQuery,
  authConfigOutputSchema,
  authResolveOutputSchema,
  avatarRemoveOutputSchema,
  bunnyTestConnectionOutputSchema,
  bunnyVideosOutputSchema,
  courseOutputSchema,
  checkoutSessionOutputSchema,
  checkoutInlineRetireOutputSchema,
  couponCheckoutValidationOutputSchema,
  couponOutputSchema,
  couponOptionsOutputSchema,
  couponStatsDetailOutputSchema,
  couponStatsExportOutputSchema,
  couponStatsOutputSchema,
  courseStructureOutputSchema,
  coursesListOutputSchema,
  contentHistoryOutputSchema,
  contentVersionOutputSchema,
  contentVersionRestoreOutputSchema,
  devGrantOutputSchema,
  devEmailOutputSchema,
  devMagicLinkOutputSchema,
  grantCreateOutputSchema,
  grantRevokeOutputSchema,
  healthOutputSchema,
  healthLiveOutputSchema,
  healthReadyOutputSchema,
  imageAssetCompleteOutputSchema,
  imageAssetUploadOutputSchema,
  shopImageAssetCompleteOutputSchema,
  shopImageAssetUploadOutputSchema,
  impersonationStartOutputSchema,
  impersonationStopOutputSchema,
  tenantAuditEventsOutputSchema,
  ifirmaTestConnectionOutputSchema,
  integrationTestOutputSchema,
  storageConfigureOutputSchema,
  storageProbeOutputSchema,
  ksefTestConnectionOutputSchema,
  emailDispatchOutputSchema,
  EMAIL_DISPATCH_SECRET_HEADER,
  lessonOutputSchema,
  lessonsListOutputSchema,
  lessonReferencesOutputSchema,
  lessonDeleteOutputSchema,
  lessonAttachmentCompleteOutputSchema,
  lessonAttachmentDeleteOutputSchema,
  lessonAttachmentUploadOutputSchema,
  lessonAttachmentsOutputSchema,
  productDownloadAssetsOutputSchema,
  downloadCopiesOutputSchema,
  productDownloadCompleteOutputSchema,
  productDownloadDeleteOutputSchema,
  productDownloadUploadOutputSchema,
  m2mEnrollOutputSchema,
  m2mTransactionalMessageOutputSchema,
  m2mTransactionalMessageStatusOutputSchema,
  m2mImportBatchOutputSchema,
  m2mImportValidationOutputSchema,
  marketingConsentDefinitionOutputSchema,
  marketingConsentDefinitionDetailOutputSchema,
  marketingConsentDefinitionsOutputSchema,
  marketingAudiencePreviewOutputSchema,
  marketingCampaignOutputSchema,
  marketingCampaignDetailOutputSchema,
  marketingCampaignUncertainOutputSchema,
  marketingCampaignUncertainResolveOutputSchema,
  marketingCampaignsOutputSchema,
  marketingCampaignTestOutputSchema,
  marketingDocumentDetailOutputSchema,
  marketingDocumentsOutputSchema,
  marketingLayoutOutputSchema,
  marketingLayoutsOutputSchema,
  marketingSesSettingsOutputSchema,
  marketingSesIdentitiesOutputSchema,
  marketingSesIdentityStartOutputSchema,
  marketingSesOnboardingStatusSchema,
  marketingSesProvisionOutputSchema,
  marketingSesSimulatorOutputSchema,
  marketingReputationOutputSchema,
  marketingSuppressionOutputSchema,
  marketingSuppressionsOutputSchema,
  emailSendDetailOutputSchema,
  emailSendsExportOutputSchema,
  emailSendsOutputSchema,
  memberEmailSendsOutputSchema,
  globalSchedulerRunOutputSchema,
  globalSchedulerRunsOutputSchema,
  SCHEDULER_OPERATOR_SECRET_HEADER,
  SECRET_FINGERPRINT_READ_SECRET_HEADER,
  tenantSchedulerRunOutputSchema,
  tenantSchedulerRunsOutputSchema,
  eventDeleteOutputSchema,
  eventIcsOutputSchema,
  eventOutputSchema,
  eventsListOutputSchema,
  memberUpcomingEventsOutputSchema,
  accountSessionsOutputSchema,
  accountSessionRevokeOutputSchema,
  accountEmailChangeConfirmOutputSchema,
  accountEmailChangeRequestOutputSchema,
  meOutputSchema,
  meProfileUpdateOutputSchema,
  messagesListOutputSchema,
  messagesReadOutputSchema,
  messagesSendOutputSchema,
  messagesStartOutputSchema,
  messagesThreadOutputSchema,
  messagesBlockOutputSchema,
  messagesUnreadOutputSchema,
  memberBillingOrdersOutputSchema,
  memberBanOutputSchema,
  memberCreateOutputSchema,
  memberDataExportOutputSchema,
  memberErasureRequestOutputSchema,
  memberErasureRequestMutationOutputSchema,
  memberErasureRequestsOutputSchema,
  memberGrantsOutputSchema,
  memberCommerceOutputSchema,
  memberLearningSummaryOutputSchema,
  memberNavigationOutputSchema,
  memberHomeFeedOutputSchema,
  memberTimelineOutputSchema,
  memberProgressResetOutputSchema,
  memberRemoveOutputSchema,
  membersListOutputSchema,
  membersExportOutputSchema,
  moduleOutputSchema,
  modulesListOutputSchema,
  myProductsOutputSchema,
  nextLessonOutputSchema,
  notificationReadOutputSchema,
  notificationsListOutputSchema,
  notificationsReadAllOutputSchema,
  notificationsUnreadOutputSchema,
  ordersListOutputSchema,
  ordersReconciliationOutputSchema,
  paymentEventRejectionsOutputSchema,
  orderDetailOutputSchema,
  orderBillingCorrectionOutputSchema,
  billingLookupOutputSchema,
  invoiceOutputSchema,
  invoicePreviewOutputSchema,
  invoicePreviewPdfOutputSchema,
  ordersExportOutputSchema,
  productPriceCreateOutputSchema,
  productPriceDeactivateOutputSchema,
  productPricesListOutputSchema,
  productStockOutputSchema,
  productStockWriteOutputSchema,
  salesSummaryOutputSchema,
  subscriptionSimulateOutputSchema,
  discussionOutputSchema,
  postOutputSchema,
  postPurgeOutputSchema,
  postPinOutputSchema,
  postReportOutputSchema,
  reportResolveOutputSchema,
  reportsListOutputSchema,
  dmReportOutputSchema,
  dmReportResolveOutputSchema,
  dmReportsListOutputSchema,
  postReactOutputSchema,
  postsSearchOutputSchema,
  spaceDeleteOutputSchema,
  spaceFeedOutputSchema,
  spaceFollowOutputSchema,
  spaceSeenOutputSchema,
  spaceOutputSchema,
  spacesListOutputSchema,
  staffSpacesListOutputSchema,
  productsAccessItemsOutputSchema,
  productsAccessIssuesOutputSchema,
  progressOutputSchema,
  publicNavigationOutputSchema,
  publicSurfacesOutputSchema,
  publicOfferOutputSchema,
  publicPaymentConfigOutputSchema,
  publicParcelLockerOutputSchema,
  publicCheckoutSessionStatusOutputSchema,
  stripeTestSessionOutputSchema,
  checkoutTestTokenMintOutputSchema,
  checkoutTestTokenRedeemOutputSchema,
  stripeTestRemoveOutputSchema,
  productsCreateOutputSchema,
  productsListOutputSchema,
  productsPublishOutputSchema,
  productsUnpublishOutputSchema,
  productsUpdateOutputSchema,
  simulatePurchaseOutputSchema,
  stripeConfigureOutputSchema,
  stripeProbePermissionsOutputSchema,
  stripeWebhookOutputSchema,
  studentCoursesOutputSchema,
  studentLessonOutputSchema,
  studentLessonPlaybackOutputSchema,
  supportMessageOutputSchema,
  platformDataResetOutputSchema,
  tenantCreateOutputSchema,
  tenantListOutputSchema,
  tenantSecretsListOutputSchema,
  tenantSecretSetOutputSchema,
  tenantSecretDeleteOutputSchema,
  tenantSettingsOutputSchema,
  memberSettingsOutputSchema,
  tenantRedirectsOutputSchema,
  tenantRedirectOutputSchema,
  tenantRedirectDeleteOutputSchema,
  tenantRoutingOutputSchema,
  tenantDomainRemovalOutputSchema,
  surfaceAssignmentsOutputSchema,
  termsConsentOutputSchema,
  onboardingOutputSchema,
  tenantSetupReadinessOutputSchema,
  threadSubscriptionOutputSchema,
  type ApiKeyCreateInput,
  type ApiKeyImportAuditQuery,
  type ApiKeyRevokeInput,
  type AuthResolveRequest,
  type CourseCreateInput,
  type CheckoutCartSessionRequest,
  type CheckoutSessionRequest,
  type CheckoutInlineRetireRequest,
  type CouponCartCheckoutValidationRequest,
  type CouponCheckoutValidationRequest,
  type CouponArchiveRequest,
  type ContentVersionRestoreInput,
  type CouponCreateRequest,
  type CouponStatsExportQueryInput,
  type CouponStatsQueryInput,
  type CourseUpdateInput,
  type GrantCreateInput,
  type GrantRevokeInput,
  type HttpMethod,
  type IntegrationTestInput,
  type StorageConfigureInput,
  type StorageProbeInput,
  type StripeConfigureInput,
  type LastViewedInput,
  type LessonCompleteInput,
  type LessonUncompleteInput,
  type MemberProgressResetInput,
  type LessonCreateInput,
  type LessonUpdateInput,
  type LessonAttachmentUploadRequest,
  type ImageAssetUploadRequest,
  type ProductDownloadUploadRequest,
  type M2mEnrollRequest,
  type M2mTransactionalMessageRequest,
  type MarketingConsentDefinitionCreateInput,
  type MarketingConsentDefinitionUpdateInput,
  type MarketingAudiencePreviewInput,
  type MarketingCampaignCreateInput,
  type MarketingCampaignActionInput,
  type MarketingCampaignUncertainInput,
  type MarketingCampaignScheduleInput,
  type MarketingCampaignUpdateInput,
  type MarketingDocumentCreateInput,
  type MarketingDocumentPublishInput,
  type MarketingDocumentUpdateInput,
  type MarketingLayoutSaveInput,
  type MarketingSesSettingsUpdateInput,
  type MarketingSesIdentityStartInput,
  type MarketingSuppressionCreateInput,
  type EmailSendsExportQueryInput,
  type EmailSendsQueryInput,
  type SchedulerRunsQueryInput,
  type EventCreateInput,
  type EventRefInput,
  type EventRsvpInput,
  type EventUpdateInput,
  type EventsBySpaceInput,
  type MemberUpcomingEventsInput,
  type PublicSpaceEventInput,
  type AccountSessionRevokeInput,
  type AccountEmailChangeConfirmInput,
  type AccountEmailChangeRequestInput,
  type MeProfileUpdateInput,
  type MessagesListInput,
  type MessagesBlockInput,
  type MessagesReadInput,
  type MessagesSendInput,
  type MessagesStartInput,
  type MessagesThreadInput,
  type MemberHomeFeedGetInput,
  type MemberRemoveInput,
  type ImpersonationStartRequest,
  type TenantAuditEventsQueryInput,
  type MemberBanInput,
  type MemberCreateInput,
  type MemberErasureRequestCreateInput,
  type MemberErasureRequestsQueryInput,
  type ModuleAttachInput,
  type ModuleDetachInput,
  type ModuleCreateInput,
  type ModuleUpdateInput,
  type NotificationReadInput,
  type NotificationsListInput,
  type OrdersListQueryInput,
  type OrdersReconciliationQueryInput,
  type PaymentEventRejectionsQueryInput,
  type OrdersExportQueryInput,
  type ProductPriceCreateInput,
  type ProductPriceDeactivateInput,
  type ProductStockAdjustInput,
  type ProductStockEnableInput,
  type ProductStockThresholdInput,
  type SubscriptionSimulateInput,
  type DiscussionGetInput,
  type DiscussionThreadGetInput,
  type PostCreateInput,
  type PostDeleteInput,
  type PostPinInput,
  type PostReportInput,
  type DmReportInput,
  type DmReportResolveInput,
  type DmReportsListInput,
  type ReportResolveInput,
  type ReportsListInput,
  type PostReactInput,
  type PostUpdateInput,
  type PostsSearchInput,
  type SpaceArchiveInput,
  type SpaceCreateInput,
  type SpaceDeleteInput,
  type PublicSpaceThreadGetInput,
  type SpaceFeedGetInput,
  type SpaceFollowInput,
  type SpaceSeenInput,
  type SpaceUpdateInput,
  type SupportMessageInput,
  type PlatformDataResetInput,
  type ProductsAccessItemsInput,
  type ProductsPublishInput,
  type ProductsUnpublishInput,
  type ProductsUpdateInput,
  type ReadMethod,
  type SimulatePurchaseInput,
  type TenantCreateInput,
  type TenantSecretDeleteInput,
  type TenantSecretSetInput,
  type TenantDomainInput,
  type TenantRedirectsQueryInput,
  type TenantRedirectCreateBody,
  type TenantRedirectDeleteBody,
  type TenantRedirectUpdateBody,
  type TenantSettingsUpdateInput,
  type TermsConsentRequest,
  type WriteMethod,
} from '#core/contract/index.js';
import {
  appError,
  err,
  forbidden,
  internal,
  isChangeProposalReference,
  notFound,
  ok,
  shopCourseCatalogIdSchema,
  unauthorized,
  validation,
  type AppError,
  type DevGrantInput,
  type MemberExportFormat,
  type NewProductInput,
  type Result,
  type ImportValidateRequest,
  type ImportWriteRequest,
} from '#core/domain/index.js';

import { uploadPresignedStorageAsset } from './storage-assets.js';

declare const HTTP_METHOD_BRAND: unique symbol;

/**
 * Phantom read/write tag on a call's result, driven by the contract's HTTP
 * method. Optional and never assigned at runtime (zero cost, no `as`): a plain
 * `Result` is assignable, yet a `'GET'`-tagged result is not assignable to a
 * `'POST'`-tagged one, so `defineQuery`/`defineMutation` can reject mismatches.
 */
type Branded<T, M extends HttpMethod> = T & { readonly [HTTP_METHOD_BRAND]?: M };
export type ReadResult<T> = Branded<Result<T, AppError>, ReadMethod>;
export type WriteResult<T> = Branded<Result<T, AppError>, WriteMethod>;

/** Same-origin SSE endpoint for the browser EventSource wrapper. */
export const NOTIFICATIONS_STREAM_PATH = API_ROUTES.notificationsStream.path;

export const changeProposalImagePath = (proposalId: string, digest: string): string =>
  API_ROUTES.changeProposalImage.path.replace(':id', encodeURIComponent(proposalId)).replace(':digest', encodeURIComponent(digest));

export interface ApiClientOptions {
  /** '' for same-origin (web); absolute URL for CLI and other clients. */
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Never follow a redirect: the extra headers carry a credential that must not reach another URL. */
  refuseRedirects?: boolean | { label: string };
  /** Extra headers per request: Authorization bearer token, X-Tenant, ... */
  headers?: () => Record<string, string>;
  /**
   * W3C `traceparent` for the currently active span, or `undefined` when no
   * trace is active. Injected header-provider (bound in the composition root)
   * rather than an in-core OTel dependency: keeps `core/client` framework- and
   * SDK-free and makes propagation trivially testable by passing a stub.
   */
  traceparent?: () => string | undefined;
}

export interface LessonAttachmentFileUpload extends LessonAttachmentUploadRequest {
  lessonId: string;
  body: Blob;
}

export interface ProductDownloadFileUpload extends ProductDownloadUploadRequest {
  productId: string;
  body: BodyInit;
}

export interface ImageAssetFileUpload extends ImageAssetUploadRequest {
  body: BodyInit;
}

export type StagedDownloadFileUpload = z.input<typeof shopDownloadContracts.uploadStagedDownload.input> & { body: BodyInit };

const isRedirectFailure = (cause: unknown): boolean => {
  if (!(cause instanceof Error)) return false;
  if (cause.message.toLowerCase().includes('redirect')) return true;
  return cause.cause instanceof Error && cause.cause.message.toLowerCase().includes('redirect');
};

const OPERATOR_REDIRECT_REFUSED = 'Operator request refused a redirect';
const REDIRECT_REFUSED = 'Request refused a redirect';

export const isRedirectRefusal = (error: AppError): boolean =>
  error.code === 'internal' && (error.message === REDIRECT_REFUSED || error.message === OPERATOR_REDIRECT_REFUSED);

export type ApiFailureSource = 'network' | 'server' | 'client';

const failureSources = new WeakMap<AppError, Exclude<ApiFailureSource, 'client'>>();

const failedAt = (source: Exclude<ApiFailureSource, 'client'>, error: AppError): AppError => {
  failureSources.set(error, source);
  return error;
};

// A failure the client makes up while reading an answer shares the `internal` code with the server's own internal error; only the source tells them apart.
export const apiFailureSource = (error: AppError): ApiFailureSource => failureSources.get(error) ?? 'client';

export const REDACTED_OPERATOR_SECRET = '[redacted operator secret]';
export const REDACTED_SECRET_FINGERPRINT_READ_SECRET = '[redacted secret fingerprint read secret]';

const CREDENTIAL_HEADER_REDACTIONS: ReadonlyArray<readonly [header: string, redaction: string]> = [
  [SCHEDULER_OPERATOR_SECRET_HEADER, REDACTED_OPERATOR_SECRET],
  [SECRET_FINGERPRINT_READ_SECRET_HEADER, REDACTED_SECRET_FINGERPRINT_READ_SECRET],
];

type CredentialRedaction = { value: string; redaction: string };

const HTTP_WHITESPACE = new Set(['\t', '\n', '\r', ' ']);

const withoutHttpWhitespaceEdges = (value: string): string => {
  let start = 0;
  let end = value.length;
  while (start < end && HTTP_WHITESPACE.has(value.charAt(start))) start += 1;
  while (end > start && HTTP_WHITESPACE.has(value.charAt(end - 1))) end -= 1;
  return value.slice(start, end);
};
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A credential reaches the server header-normalized and may come back that way, so its edge-trimmed forms are secret too; one pass keeps a marker from being rewritten by a shorter form.
export const redactCredentials = (text: string, credentials: readonly CredentialRedaction[]): string => {
  const redactions = new Map<string, string>();
  for (const { value, redaction } of credentials) {
    for (const form of [value, withoutHttpWhitespaceEdges(value), value.trim()]) {
      if (form !== '' && !redactions.has(form)) redactions.set(form, redaction);
    }
  }
  if (redactions.size === 0) return text;
  const pattern = new RegExp([...redactions.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'), 'g');
  return text.replace(pattern, (form) => redactions.get(form) ?? form);
};

const sentCredentialOf = (headers: Readonly<Record<string, string>>): CredentialRedaction | undefined => {
  for (const [name, value] of Object.entries(headers)) {
    const credential = CREDENTIAL_HEADER_REDACTIONS.find(([header]) => header === name.toLowerCase());
    if (credential !== undefined) return { value, redaction: credential[1] };
  }
  return undefined;
};

const withoutSecret = (value: unknown, secret: CredentialRedaction): unknown => {
  if (typeof value === 'string') return redactCredentials(value, [secret]);
  if (Array.isArray(value)) return value.map((item) => withoutSecret(item, secret));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [withoutSecret(key, secret), withoutSecret(item, secret)]));
};

const serverErrorWithout = (error: AppError, secret: CredentialRedaction | undefined): AppError =>
  secret === undefined
    ? error
    : appError(error.code, redactCredentials(error.message, [secret]), withoutSecret(error.details, secret));

type RedactedResponse = { label: string; details: z.ZodType<{ reason: string }> };

export interface UnenvelopedJson<T> {
  label: string;
  init: Pick<RequestInit, 'referrerPolicy' | 'cache'>;
  decode: (response: Response, payload: unknown) => Result<T, AppError>;
}

const ORGANIZATION_STRIPE_RESPONSE: RedactedResponse = { label: 'organization Stripe request', details: organizationStripeErrorDetailsSchema };
const PAYMENT_SOURCE_RESPONSE: RedactedResponse = { label: 'payment source request', details: paymentSourceErrorDetailsSchema };
const EMAIL_SOURCE_RESPONSE: RedactedResponse = { label: 'e-mail source request', details: emailSourceErrorDetailsSchema };
const INVOICING_SOURCE_RESPONSE: RedactedResponse = { label: 'invoicing source request', details: invoicingSourceErrorDetailsSchema };

const PAYMENT_SOURCE_REQUEST = { headers: {}, redactErrors: true, redactResponseErrors: true, redactedResponse: PAYMENT_SOURCE_RESPONSE };
const EMAIL_SOURCE_REQUEST = { headers: {}, redactErrors: true, redactResponseErrors: true, redactedResponse: EMAIL_SOURCE_RESPONSE };
const INVOICING_SOURCE_REQUEST = { headers: {}, redactErrors: true, redactResponseErrors: true, redactedResponse: INVOICING_SOURCE_RESPONSE };

const redactResponseError = ({ code, details }: AppError, redacted: RedactedResponse): AppError => {
  const parsed = redacted.details.safeParse(details);
  return { code, message: 'Request failed', ...(parsed.success ? { details: parsed.data } : {}) };
};

export const request = async <S extends z.ZodTypeAny, M extends HttpMethod>(
  options: ApiClientOptions,
  method: M,
  path: string,
  outputSchema: S,
  body?: unknown,
  signal?: AbortSignal,
  raw?: { body?: BodyInit; headers: Record<string, string>; multipart?: boolean; redactErrors?: boolean; redactResponseErrors?: boolean; redactedResponse?: RedactedResponse; responseFilename?: string; responseHeader?: { name: string; minimumVersion: number; error: AppError }; responseBinary?: string | readonly string[]; emptyBinary?: boolean; protectedRead?: boolean; refuseRedirect?: boolean; unenveloped?: UnenvelopedJson<z.output<S>> },
): Promise<Branded<Result<z.output<S>, AppError>, M>> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const traceparent = options.traceparent?.();
  let redirectRefused = typeof options.refuseRedirects === 'object'
    ? `${options.refuseRedirects.label} request to ${path} refused a redirect`
    : options.refuseRedirects === true ? REDIRECT_REFUSED : null;
  if (raw?.unenveloped !== undefined || raw?.refuseRedirect === true) redirectRefused = REDIRECT_REFUSED;
  let response: Response;
  try {
    const headers: Record<string, string> = {
      ...((body === undefined && raw?.body === undefined) || raw?.multipart === true ? {} : { 'content-type': 'application/json' }),
      ...(traceparent === undefined ? {} : { traceparent }),
      ...options.headers?.(),
      ...raw?.headers,
    };
    if (raw?.redactResponseErrors === true || sentCredentialOf(headers) !== undefined) {
      redirectRefused = OPERATOR_REDIRECT_REFUSED;
    }
    response = await fetchImpl(`${options.baseUrl}${path}`, {
      method,
      headers,
      body: raw?.body ?? (body === undefined ? null : JSON.stringify(body)),
      credentials: 'include',
      ...(redirectRefused === null ? {} : { redirect: 'error' as const }),
      ...raw?.unenveloped?.init,
      signal: signal ?? null,
    });
  } catch (cause) {
    if (redirectRefused !== null && isRedirectFailure(cause)) return err(internal(redirectRefused));
    return err(failedAt('network', internal(raw?.unenveloped !== undefined ? `${raw.unenveloped.label} request failed` : raw?.redactErrors === true || raw?.redactResponseErrors === true
      ? 'Operator request failed' : `Network error calling ${path}: ${String(cause)}`)));
  }

  if (redirectRefused !== null && (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))) {
    return err(internal(redirectRefused));
  }

  if (raw?.protectedRead === true) {
    if (response.status === 401) return err(failedAt('server', unauthorized()));
    if (response.status === 403) return err(failedAt('server', forbidden()));
    if (response.status === 404) return err(failedAt('server', notFound()));
  }

  if (response.ok && raw?.responseHeader !== undefined) {
    const version = response.headers.get(raw.responseHeader.name) ?? '';
    if (version === '') return err(raw.responseHeader.error);
    if (!/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(Number(version))) return err(internal('Response version does not match the contract'));
    if (Number(version) < raw.responseHeader.minimumVersion) return err(raw.responseHeader.error);
  }

  if (response.ok && raw?.responseFilename !== undefined) {
    if (!response.headers.get('content-type')?.startsWith('text/csv')) return err(internal('Invalid CSV response content type'));
    const parsed = outputSchema.safeParse({ filename: raw.responseFilename, mimeType: response.headers.get('content-type') ?? 'text/csv', content: await response.text() });
    return parsed.success ? ok(parsed.data) : err(internal('Invalid export response'));
  }

  if (response.ok && raw?.responseBinary !== undefined) {
    if (response.status === 204 && raw.emptyBinary === true) {
      const parsed = outputSchema.safeParse(null);
      return parsed.success ? ok(parsed.data) : err(internal('Invalid empty download response'));
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!(typeof raw.responseBinary === 'string' ? contentType.startsWith(raw.responseBinary) : raw.responseBinary.includes(contentType))) return err(internal('Invalid download response content type'));
    const filename = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
    const parsed = outputSchema.safeParse({ filename, contentType, bytes: new Uint8Array(await response.arrayBuffer()) });
    return parsed.success ? ok(parsed.data) : err(internal('Invalid download response'));
  }

  const redacted = raw?.redactResponseErrors === true ? raw.redactedResponse ?? ORGANIZATION_STRIPE_RESPONSE : null;
  const diagnosticPath = raw?.unenveloped?.label ?? (redacted === null ? path : redacted.label);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return err(internal(`Non-JSON response from ${diagnosticPath} (HTTP ${response.status})`));
  }

  if (raw?.unenveloped !== undefined) return raw.unenveloped.decode(response, payload);
  const envelope = looseEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return err(internal(`Response from ${diagnosticPath} does not match the contract envelope`));
  }
  if (!envelope.data.ok) {
    if (redacted !== null) return err(failedAt('server', redactResponseError(envelope.data.error, redacted)));
    const sentCredential = raw?.redactErrors === true ? sentCredentialOf(raw.headers) : undefined;
    return err(failedAt('server', serverErrorWithout(envelope.data.error, sentCredential)));
  }

  const data = outputSchema.safeParse(envelope.data.data);
  if (!data.success) {
    return err(internal(`Response data from ${diagnosticPath} does not match the contract`));
  }
  return ok(data.data);
};

const SESSION_IMAGE_ASSET_SCHEMAS = { begin: imageAssetUploadOutputSchema, complete: imageAssetCompleteOutputSchema };

const SHOP_IMAGE_ASSET_SCHEMAS = { begin: shopImageAssetUploadOutputSchema, complete: shopImageAssetCompleteOutputSchema };

const uploadImageAsset = <Begin extends z.ZodType<{ key: string; upload: { url: string; headers: Record<string, string> } }, z.ZodTypeDef, unknown>, Complete extends z.ZodTypeAny>(
  options: ApiClientOptions,
  begin: { method: 'POST'; path: string },
  complete: { method: 'POST'; path: string },
  schemas: { begin: Begin; complete: Complete },
  input: ImageAssetFileUpload,
  signal?: AbortSignal,
) =>
  uploadPresignedStorageAsset(
    input,
    options.fetchImpl ?? fetch,
    () => request(
      options,
      begin.method,
      begin.path,
      schemas.begin,
      {
        kind: input.kind,
        fileName: input.fileName,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
      },
      signal,
    ),
    (started) => started.upload,
    (started) => request(
      options,
      complete.method,
      complete.path,
      schemas.complete,
      { key: started.key },
      signal,
    ),
    signal,
  );

/** The single typed gateway to the API. No client ever hand-writes HTTP. */
const directoryQuery = (input: object, drop: readonly string[] = ['contactId', 'listId', 'importId']): string => new URLSearchParams(Object.entries(input).filter(([key, value]) => value !== undefined && !drop.includes(key)).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])).toString();

const furgonetkaOrderPath = (path: string, orderId: string) => path.replace(':orderId', encodeURIComponent(orderId));
const furgonetkaOrderMethods = (options: ApiClientOptions, routes: {
  [K in 'furgonetkaShipment' | 'furgonetkaQuote' | 'furgonetkaBuy' | 'furgonetkaRefresh' | 'furgonetkaDiscard' | 'furgonetkaLabel']: { path: string };
}) => ({
  furgonetkaShipment: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaShipment.input>, signal?: AbortSignal) =>
    request(options, 'GET', furgonetkaOrderPath(routes.furgonetkaShipment.path, orderId), furgonetkaOrderContracts.furgonetkaShipment.output, undefined, signal),
  furgonetkaQuote: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaQuote.input>, signal?: AbortSignal) =>
    request(options, 'POST', furgonetkaOrderPath(routes.furgonetkaQuote.path, orderId), furgonetkaOrderContracts.furgonetkaQuote.output, body, signal),
  furgonetkaBuy: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaBuy.input>, signal?: AbortSignal) =>
    request(options, 'POST', furgonetkaOrderPath(routes.furgonetkaBuy.path, orderId), furgonetkaOrderContracts.furgonetkaBuy.output, body, signal),
  furgonetkaRefresh: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaRefresh.input>, signal?: AbortSignal) =>
    request(options, 'POST', furgonetkaOrderPath(routes.furgonetkaRefresh.path, orderId), furgonetkaOrderContracts.furgonetkaRefresh.output, body, signal),
  furgonetkaDiscard: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaDiscard.input>, signal?: AbortSignal) =>
    request(options, 'POST', furgonetkaOrderPath(routes.furgonetkaDiscard.path, orderId), furgonetkaOrderContracts.furgonetkaDiscard.output, {}, signal),
  furgonetkaLabel: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaLabel.input>, signal?: AbortSignal) =>
    request(options, 'POST', furgonetkaOrderPath(routes.furgonetkaLabel.path, orderId), furgonetkaOrderContracts.furgonetkaLabel.output,
      {}, signal, { headers: {}, responseBinary: FURGONETKA_LABEL_MIME_TYPES, emptyBinary: true }),
});

export const createApiClient = (options: ApiClientOptions) => ({
  furgonetkaShipment: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaShipment.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaShipment.method, furgonetkaOrderPath(API_ROUTES.furgonetkaShipment.path, orderId), furgonetkaOrderContracts.furgonetkaShipment.output, undefined, signal),
  furgonetkaQuote: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaQuote.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaQuote.method, furgonetkaOrderPath(API_ROUTES.furgonetkaQuote.path, orderId), furgonetkaOrderContracts.furgonetkaQuote.output, body, signal),
  furgonetkaBuy: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaBuy.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaBuy.method, furgonetkaOrderPath(API_ROUTES.furgonetkaBuy.path, orderId), furgonetkaOrderContracts.furgonetkaBuy.output, body, signal),
  furgonetkaRefresh: ({ orderId, ...body }: z.input<typeof furgonetkaOrderContracts.furgonetkaRefresh.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaRefresh.method, furgonetkaOrderPath(API_ROUTES.furgonetkaRefresh.path, orderId), furgonetkaOrderContracts.furgonetkaRefresh.output, body, signal),
  furgonetkaDiscard: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaDiscard.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaDiscard.method, furgonetkaOrderPath(API_ROUTES.furgonetkaDiscard.path, orderId), furgonetkaOrderContracts.furgonetkaDiscard.output, {}, signal),
  furgonetkaLabel: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaLabel.input>, signal?: AbortSignal) =>
    request(options, API_ROUTES.furgonetkaLabel.method, furgonetkaOrderPath(API_ROUTES.furgonetkaLabel.path, orderId), furgonetkaOrderContracts.furgonetkaLabel.output,
      {}, signal, { headers: {}, responseBinary: FURGONETKA_LABEL_MIME_TYPES, emptyBinary: true }),
  furgonetkaSendingCode: ({ orderId }: z.input<typeof furgonetkaOrderContracts.furgonetkaSendingCode.input>) =>
    request(options, 'POST', furgonetkaOrderPath(API_ROUTES.furgonetkaSendingCode.path, orderId), furgonetkaOrderContracts.furgonetkaSendingCode.output, {}),
  furgonetkaConsent: ({ orderId, consent }: z.input<typeof furgonetkaOrderContracts.furgonetkaConsent.input>) =>
    request(options, 'POST', furgonetkaOrderPath(API_ROUTES.furgonetkaConsent.path, orderId), furgonetkaOrderContracts.furgonetkaConsent.output, { consent }),
  publicMetaCapiConsent: (input: MetaCapiDecisionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.publicMetaCapiConsent.method, API_ROUTES.publicMetaCapiConsent.path, metaCapiStateSchema, input, signal),
  metaCapiEvents: (signal?: AbortSignal) =>
    request(options, API_ROUTES.metaCapiEvents.method, API_ROUTES.metaCapiEvents.path, metaCapiEventsOutputSchema, undefined, signal),
  metaCapiConsents: (signal?: AbortSignal) =>
    request(options, API_ROUTES.metaCapiConsents.method, API_ROUTES.metaCapiConsents.path, metaCapiConsentsOutputSchema, undefined, signal),
  withdrawMetaCapiConsent: (input: { orderId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.withdrawMetaCapiConsent.method, API_ROUTES.withdrawMetaCapiConsent.path, metaCapiStateSchema, input, signal),
  verifyOrder: (input: z.input<typeof orderVerificationContracts.verifyOrder.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.verifyOrder.path.replace(':reference', encodeURIComponent(input.reference)), orderVerificationContracts.verifyOrder.output, undefined, signal),
  shipxShipment: (input: z.input<typeof shipxContracts.shipxShipment.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.shipxShipment.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipxShipment.output, undefined, signal),
  shipmentTrackingHistory: (input: z.input<typeof shipxContracts.shipmentTrackingHistory.input>, signal?: AbortSignal) => request(options, API_ROUTES.shipmentTrackingHistory.method, API_ROUTES.shipmentTrackingHistory.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipmentTrackingHistory.output, undefined, signal),
  shipxRefresh: (input: z.input<typeof shipxContracts.shipxRefresh.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipxRefresh.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipxRefresh.output, {}, signal),
  shipxCreate: (input: z.input<typeof shipxContracts.shipxCreate.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipxCreate.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipxCreate.output, input, signal),
  shipxDiscard: (input: z.input<typeof shipxContracts.shipxDiscard.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipxDiscard.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipxDiscard.output, {}, signal),
  shipxLabel: (input: z.input<typeof shipxContracts.shipxLabel.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipxLabel.path.replace(':orderId', encodeURIComponent(input.orderId)), shipxContracts.shipxLabel.output, {}, signal, { headers: {}, responseBinary: 'application/pdf' }),
  furgonetkaSettings: (signal?: AbortSignal) => request(options, API_ROUTES.furgonetkaSettings.method, API_ROUTES.furgonetkaSettings.path, furgonetkaContracts.settings.output, undefined, signal),
  furgonetkaConfigure: (input: FurgonetkaConfigureInput, signal?: AbortSignal) => request(options, API_ROUTES.furgonetkaConfigure.method, API_ROUTES.furgonetkaConfigure.path, furgonetkaContracts.configure.output, input, signal),
  furgonetkaServices: (input: FurgonetkaSlotInput, signal?: AbortSignal) => request(options, API_ROUTES.furgonetkaServices.method, serviceQuery(API_ROUTES.furgonetkaServices.path, input), furgonetkaContracts.services.output, undefined, signal),
  furgonetkaOAuthStart: (input: z.input<typeof furgonetkaContracts.start.input>) => request(options, API_ROUTES.furgonetkaOAuthStart.method, API_ROUTES.furgonetkaOAuthStart.path, furgonetkaContracts.start.output, input),
  furgonetkaDisconnect: (input: FurgonetkaSlotInput) => request(options, API_ROUTES.furgonetkaDisconnect.method, API_ROUTES.furgonetkaDisconnect.path, furgonetkaContracts.disconnect.output, input),
  furgonetkaWebhook: (input: FurgonetkaSlotInput, signal?: AbortSignal) => request(options, API_ROUTES.furgonetkaWebhook.method, serviceQuery(API_ROUTES.furgonetkaWebhook.path, input), furgonetkaContracts.webhook.output, undefined, signal),
  furgonetkaWebhookRotate: (input: FurgonetkaSlotInput) => request(options, API_ROUTES.furgonetkaWebhookRotate.method, API_ROUTES.furgonetkaWebhookRotate.path, furgonetkaContracts.webhook.output, input),
  furgonetkaMapClient: (input: FurgonetkaSlotInput) => request(options, API_ROUTES.furgonetkaMapClient.method, API_ROUTES.furgonetkaMapClient.path, furgonetkaContracts.mapClient.output, input),

  shipxWebhook: (input: z.input<typeof shipxContracts.shipxWebhook.input>, signal?: AbortSignal) => request(options, 'GET', `${API_ROUTES.shipxWebhook.path}?${new URLSearchParams(input).toString()}`, shipxContracts.shipxWebhook.output, undefined, signal),
  shipxWebhookRotate: (input: z.input<typeof shipxContracts.shipxWebhook.input>) => request(options, 'POST', API_ROUTES.shipxWebhookRotate.path, shipxContracts.shipxWebhook.output, input),
  shipxSettings: (signal?: AbortSignal) => request(options, 'GET', API_ROUTES.shipxSettings.path, shipxContracts.shipxSettings.output, undefined, signal),
  shipxConfigure: (input: z.input<typeof shipxContracts.shipxConfigure.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipxConfigure.path, shipxContracts.shipxConfigure.output, input, signal),
  shipOrder: (input: z.input<typeof orderFulfilmentContracts.shipOrder.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.shipOrder.path.replace(':orderId', encodeURIComponent(input.orderId)), orderFulfilmentContracts.shipOrder.output, input, signal),
  orderRefundPreview: (input: z.input<typeof staffRefundContracts.orderRefundPreview.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.orderRefundPreview.path.replace(':orderId', encodeURIComponent(input.orderId)), staffRefundContracts.orderRefundPreview.output, undefined, signal),
  createOrderRefund: ({ orderId, ...body }: z.input<typeof staffRefundContracts.orderRefundCreate.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.orderRefundCreate.path.replace(':orderId', encodeURIComponent(orderId)), staffRefundContracts.orderRefundCreate.output, body, signal),
  shipOrderAnyway: (input: z.input<typeof staffRefundContracts.orderShipAnyway.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.orderShipAnyway.path.replace(':orderId', encodeURIComponent(input.orderId)), staffRefundContracts.orderShipAnyway.output, {}, signal),
  correctOrderDelivery: (input: z.input<typeof orderFulfilmentContracts.correctOrderDelivery.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.correctOrderDelivery.path.replace(':orderId', encodeURIComponent(input.orderId)), orderFulfilmentContracts.correctOrderDelivery.output, input, signal),
  correctOrderPersonalization: (input: z.input<typeof orderFulfilmentContracts.correctOrderPersonalization.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.correctOrderPersonalization.path.replace(':orderId', encodeURIComponent(input.orderId)), orderFulfilmentContracts.correctOrderPersonalization.output, input, signal),
  ordersPackingList: (input: z.input<typeof orderFulfilmentContracts.ordersPackingList.input>, signal?: AbortSignal) => request(options, 'GET', `${API_ROUTES.ordersPackingList.path}?${new URLSearchParams({ format: input.format, ...(input.fulfilmentStatus === undefined ? {} : { fulfilmentStatus: input.fulfilmentStatus }), ...(input.mode === undefined ? {} : { mode: input.mode }) }).toString()}`, orderFulfilmentContracts.ordersPackingList.output, undefined, signal),
  getOrderTimeline: (orderId: string, query: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) => {
    const route = API_ROUTES.orderTimeline;
    const path = route.path.replace(':orderId', encodeURIComponent(orderId));
    const search = directoryQuery(query, []);
    return request(options, route.method, search === '' ? path : `${path}?${search}`, buyerTimelineOutputSchema, undefined, signal, { headers: {}, protectedRead: true });
  },
  getContactTimeline: (contactId: string, query: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) => {
    const route = API_ROUTES.contactTimeline;
    const path = route.path.replace(':contactId', encodeURIComponent(contactId));
    const search = directoryQuery(query, []);
    return request(options, route.method, search === '' ? path : `${path}?${search}`, buyerTimelineOutputSchema, undefined, signal, { headers: {}, protectedRead: true });
  },
  addOrderBuyerNote: (orderId: string, input: z.input<typeof buyerNoteInputSchema>, signal?: AbortSignal) =>
    request(options, API_ROUTES.orderNoteAdd.method, API_ROUTES.orderNoteAdd.path.replace(':orderId', encodeURIComponent(orderId)), buyerNoteOutputSchema, input, signal),
  addContactBuyerNote: (contactId: string, input: z.input<typeof buyerNoteInputSchema>, signal?: AbortSignal) =>
    request(options, API_ROUTES.contactNoteAdd.method, API_ROUTES.contactNoteAdd.path.replace(':contactId', encodeURIComponent(contactId)), buyerNoteOutputSchema, input, signal),
  orderChanges: async (input: z.input<typeof orderChangeContracts.orderChanges.input> = {}, signal?: AbortSignal): Promise<ReadResult<OrderChangeFeed>> => {
    const query = directoryQuery(input, []);
    const result = await request(options, API_ROUTES.orderChanges.method, query === '' ? API_ROUTES.orderChanges.path : `${API_ROUTES.orderChanges.path}?${query}`, orderChangeContracts.orderChanges.output, undefined, signal);
    if (result.ok || result.error.code !== 'feed_cursor_reset' || orderChangeContracts.orderChanges.resetDetails.safeParse(result.error.details).success) return result;
    return err(internal(`Response from ${API_ROUTES.orderChanges.path} does not match the contract`));
  },
  ossThresholdCounter: async (signal?: AbortSignal) => {
    const { crossBorderVatContracts } = await import('#core/contract/cross-border-vat.js');
    return request(options, API_ROUTES.ossThresholdCounter.method, API_ROUTES.ossThresholdCounter.path, crossBorderVatContracts.ossThresholdCounter.output, undefined, signal);
  },
  orderVatDecision: async (orderId: string, signal?: AbortSignal) => {
    const { crossBorderVatContracts } = await import('#core/contract/cross-border-vat.js');
    return request(options, API_ROUTES.orderVatDecision.method, API_ROUTES.orderVatDecision.path.replace(':orderId', encodeURIComponent(orderId)), crossBorderVatContracts.orderVatDecision.output, undefined, signal);
  },
  issueOrderLine: (input: z.input<typeof orderVerificationContracts.issueOrderLine.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.issueOrderLine.path.replace(':orderId', encodeURIComponent(input.orderId)).replace(':productId', encodeURIComponent(input.productId)), orderVerificationContracts.issueOrderLine.output, input, signal),
  operatorErasureBackfillChunk: (input: ErasureBackfillInput, secret: string) =>
    request(options, API_ROUTES.operatorErasureBackfill.method, API_ROUTES.operatorErasureBackfill.path,
      erasureBackfillChunkSchema, input, undefined, { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }, redactErrors: true }),
  provisionOperatorTenant: (input: ProvisionTenantInput, secret: string) =>
    request(options, API_ROUTES.operatorTenantProvision.method, API_ROUTES.operatorTenantProvision.path,
      provisionTenantOutputSchema, input, undefined, { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }, redactErrors: true }),
  getOperatorTenantReadiness: (slug: string, secret: string) =>
    request(options, API_ROUTES.operatorTenantReadiness.method,
      API_ROUTES.operatorTenantReadiness.path.replace(':slug', encodeURIComponent(slug)),
      operatorTenantReadinessSchema, undefined, undefined, { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }, redactErrors: true }),
  getSecretFingerprints: (secret: string) =>
    request(options, API_ROUTES.secretFingerprints.method, API_ROUTES.secretFingerprints.path,
      secretFingerprintsOutputSchema, undefined, undefined, { headers: { [SECRET_FINGERPRINT_READ_SECRET_HEADER]: secret }, redactErrors: true }),
  operatorCreateOrganization: (input: CreateOrganizationInput, secret: string) =>
    request(options, API_ROUTES.operatorOrganizationCreate.method, API_ROUTES.operatorOrganizationCreate.path,
      operatorCreateOrganizationOutputSchema, input, undefined, { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }, redactErrors: true }),
  operatorSetOrganizationLimits: (input: { organizationId: string } & OrganizationLimits, secret: string) =>
    request(options, API_ROUTES.operatorOrganizationLimits.method,
      API_ROUTES.operatorOrganizationLimits.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      operatorOrganizationLimitsOutputSchema, { maxWorkspaces: input.maxWorkspaces }, undefined,
      { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret }, redactErrors: true }),
  listOrganizations: (signal?: AbortSignal) =>
    request(options, API_ROUTES.organizations.method, API_ROUTES.organizations.path, organizationListOutputSchema, undefined, signal),
  getOrganization: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organization.method,
      API_ROUTES.organization.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationOutputSchema, undefined, signal),
  updateOrganization: (input: { organizationId: string; update: UpdateOrganizationInput }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationUpdate.method,
      API_ROUTES.organizationUpdate.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationUpdateOutputSchema, input.update, signal),
  configureOrganizationStripe: (input: { organizationId: string } & OrganizationStripeConfigureInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationStripeConfigure.method,
      API_ROUTES.organizationStripeConfigure.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationStripeConfigureOutputSchema, { mode: input.mode, restrictedKey: input.restrictedKey }, signal, { headers: {}, redactResponseErrors: true }),
  getOrganizationStripeStatus: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationStripeStatus.method,
      API_ROUTES.organizationStripeStatus.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationStripeStatusSchema, undefined, signal, { headers: {}, redactResponseErrors: true }),
  removeOrganizationStripeMode: (input: { organizationId: string; mode: StripeMode }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationStripeRemove.method,
      API_ROUTES.organizationStripeRemove.path.replace(':organizationId', encodeURIComponent(input.organizationId)).replace(':mode', encodeURIComponent(input.mode)),
      organizationStripeRemoveOutputSchema, undefined, signal, { headers: {}, redactResponseErrors: true }),
  organizationFurgonetkaSettings: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationFurgonetkaSettings.method,
      API_ROUTES.organizationFurgonetkaSettings.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationFurgonetkaContracts.settings.output, undefined, signal),
  organizationFurgonetkaConfigure: (input: { organizationId: string } & z.input<typeof organizationFurgonetkaContracts.configure.input>, signal?: AbortSignal) => {
    const { organizationId, ...body } = input;
    return request(options, API_ROUTES.organizationFurgonetkaConfigure.method,
      API_ROUTES.organizationFurgonetkaConfigure.path.replace(':organizationId', encodeURIComponent(organizationId)),
      organizationFurgonetkaContracts.configure.output, body, signal);
  },
  organizationFurgonetkaServices: (input: { organizationId: string } & FurgonetkaSlotInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationFurgonetkaServices.method,
      serviceQuery(API_ROUTES.organizationFurgonetkaServices.path.replace(':organizationId', encodeURIComponent(input.organizationId)), { slot: input.slot }),
      organizationFurgonetkaContracts.services.output, undefined, signal),
  organizationFurgonetkaOAuthStart: (input: { organizationId: string } & z.input<typeof organizationFurgonetkaContracts.start.input>) => {
    const { organizationId, ...body } = input;
    return request(options, API_ROUTES.organizationFurgonetkaOAuthStart.method,
      API_ROUTES.organizationFurgonetkaOAuthStart.path.replace(':organizationId', encodeURIComponent(organizationId)),
      organizationFurgonetkaContracts.start.output, body);
  },
  organizationFurgonetkaDisconnect: (input: { organizationId: string } & FurgonetkaSlotInput) =>
    request(options, API_ROUTES.organizationFurgonetkaDisconnect.method,
      API_ROUTES.organizationFurgonetkaDisconnect.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationFurgonetkaContracts.disconnect.output, { slot: input.slot }),
  organizationFurgonetkaWebhook: (input: { organizationId: string } & FurgonetkaSlotInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationFurgonetkaWebhook.method,
      serviceQuery(API_ROUTES.organizationFurgonetkaWebhook.path.replace(':organizationId', encodeURIComponent(input.organizationId)), { slot: input.slot }),
      organizationFurgonetkaContracts.webhook.output, undefined, signal),
  organizationFurgonetkaWebhookRotate: (input: { organizationId: string } & FurgonetkaSlotInput) =>
    request(options, API_ROUTES.organizationFurgonetkaWebhookRotate.method,
      API_ROUTES.organizationFurgonetkaWebhookRotate.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationFurgonetkaContracts.webhook.output, { slot: input.slot }),
  listOrganizationSecrets: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationSecrets.method,
      API_ROUTES.organizationSecrets.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationSecretsOutputSchema, undefined, signal),
  setOrganizationSecret: (input: { organizationId: string } & SetOrganizationSecretInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationSecretSet.method,
      API_ROUTES.organizationSecretSet.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationSecretSetOutputSchema, { key: input.key, value: input.value }, signal),
  deleteOrganizationSecret: (input: { organizationId: string; key: OrganizationSecretKey }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationSecretDelete.method,
      API_ROUTES.organizationSecretDelete.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':key', encodeURIComponent(input.key)),
      organizationSecretDeleteOutputSchema, undefined, signal),
  getWorkspaceConfigSources: (input: { organizationId: string } & OrganizationWorkspaceSelection, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceSources.method,
      API_ROUTES.organizationWorkspaceSources.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      organizationWorkspaceSourcesOutputSchema, undefined, signal),
  listOrganizationMembers: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationMembers.method,
      API_ROUTES.organizationMembers.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationMembersOutputSchema, undefined, signal),
  addOrganizationMember: (input: { organizationId: string } & OrganizationMemberInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationMemberAdd.method,
      API_ROUTES.organizationMemberAdd.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationMemberChangeOutputSchema, { email: input.email, role: input.role }, signal),
  setOrganizationMemberRole: (input: { organizationId: string } & OrganizationMemberInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationMemberRole.method,
      API_ROUTES.organizationMemberRole.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationMemberChangeOutputSchema, { email: input.email, role: input.role }, signal),
  removeOrganizationMember: (input: { organizationId: string } & OrganizationMemberSelection, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationMemberRemove.method,
      API_ROUTES.organizationMemberRemove.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationMemberChangeOutputSchema, { email: input.email }, signal),
  listOrganizationAuditEvents: (input: { organizationId: string; limit?: number }, signal?: AbortSignal) => {
    const path = API_ROUTES.organizationAuditEvents.path.replace(':organizationId', encodeURIComponent(input.organizationId));
    return request(options, API_ROUTES.organizationAuditEvents.method,
      input.limit === undefined ? path : `${path}?${new URLSearchParams({ limit: String(input.limit) }).toString()}`,
      organizationAuditEventsOutputSchema, undefined, signal);
  },
  listOrganizationWorkspaces: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaces.method,
      API_ROUTES.organizationWorkspaces.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationWorkspacesOutputSchema, undefined, signal),
  linkOrganizationWorkspace: (input: { organizationId: string } & OrganizationWorkspaceSelection, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceLink.method,
      API_ROUTES.organizationWorkspaceLink.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationWorkspaceChangeOutputSchema, { tenantId: input.tenantId }, signal),
  unlinkOrganizationWorkspace: (input: { organizationId: string } & OrganizationWorkspaceSelection, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceUnlink.method,
      API_ROUTES.organizationWorkspaceUnlink.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationWorkspaceChangeOutputSchema, { tenantId: input.tenantId }, signal),
  unlinkTenantFromOrganization: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantOrganizationUnlink.method, API_ROUTES.tenantOrganizationUnlink.path,
      organizationWorkspaceChangeOutputSchema, {}, signal),
  switchOrganizationWorkspacePaymentSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspacePaymentSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceSourceSet.method,
      API_ROUTES.organizationWorkspaceSourceSet.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      paymentSourceChangeSchema, { group: input.group, source: input.source }, signal, PAYMENT_SOURCE_REQUEST),
  restoreWorkspacePaymentSource: (input: WorkspacePaymentSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantConfigSourceSet.method, API_ROUTES.tenantConfigSourceSet.path,
      paymentSourceChangeSchema, { group: input.group, source: input.source }, signal, PAYMENT_SOURCE_REQUEST),
  getWorkspacePaymentSources: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantConfigSources.method, API_ROUTES.tenantConfigSources.path,
      workspacePaymentSourcesSchema, undefined, signal, PAYMENT_SOURCE_REQUEST),
  switchOrganizationWorkspaceEmailSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspaceEmailSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceEmailSourceSet.method,
      API_ROUTES.organizationWorkspaceEmailSourceSet.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      emailSourceChangeSchema, { source: input.source }, signal, EMAIL_SOURCE_REQUEST),
  restoreWorkspaceEmailSource: (input: WorkspaceEmailSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantEmailSourceSet.method, API_ROUTES.tenantEmailSourceSet.path,
      emailSourceChangeSchema, { source: input.source }, signal, EMAIL_SOURCE_REQUEST),
  getWorkspaceEmailSource: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantEmailSource.method, API_ROUTES.tenantEmailSource.path,
      workspaceEmailSourceSchema, undefined, signal, EMAIL_SOURCE_REQUEST),
  switchOrganizationWorkspaceInvoicingSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspaceInvoicingSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceInvoicingSourceSet.method,
      API_ROUTES.organizationWorkspaceInvoicingSourceSet.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      invoicingSourceChangeSchema, { source: input.source, ...(input.series === undefined ? {} : { series: input.series }) }, signal, INVOICING_SOURCE_REQUEST),
  restoreWorkspaceInvoicingSource: (input: WorkspaceInvoicingSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantInvoicingSourceSet.method, API_ROUTES.tenantInvoicingSourceSet.path,
      invoicingSourceChangeSchema, { source: input.source }, signal, INVOICING_SOURCE_REQUEST),
  getWorkspaceInvoicingSource: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantInvoicingSource.method, API_ROUTES.tenantInvoicingSource.path,
      workspaceInvoicingSourceSchema, undefined, signal, INVOICING_SOURCE_REQUEST),
  switchOrganizationWorkspaceShippingSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspaceShippingSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceSourceSet.method,
      API_ROUTES.organizationWorkspaceSourceSet.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      shippingSourceChangeSchema, { group: input.group, source: input.source }, signal),
  restoreWorkspaceShippingSource: (input: WorkspaceShippingSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantConfigSourceSet.method, API_ROUTES.tenantConfigSourceSet.path,
      shippingSourceChangeSchema, { group: input.group, source: input.source }, signal),
  switchOrganizationWorkspaceFurgonetkaSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspaceFurgonetkaSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationWorkspaceSourceSet.method,
      API_ROUTES.organizationWorkspaceSourceSet.path
        .replace(':organizationId', encodeURIComponent(input.organizationId))
        .replace(':tenantId', encodeURIComponent(input.tenantId)),
      furgonetkaSourceChangeSchema, { group: input.group, source: input.source }, signal),
  restoreWorkspaceFurgonetkaSource: (input: WorkspaceFurgonetkaSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantConfigSourceSet.method, API_ROUTES.tenantConfigSourceSet.path,
      furgonetkaSourceChangeSchema, { group: input.group, source: input.source }, signal),
  switchOrganizationWorkspaceStorageSource: (input: { organizationId: string; tenantId: string } & OrganizationWorkspaceStorageSourceInput, signal?: AbortSignal) => {
    const { organizationId, tenantId, ...change } = input;
    return request(options, API_ROUTES.organizationWorkspaceSourceSet.method,
      API_ROUTES.organizationWorkspaceSourceSet.path
        .replace(':organizationId', encodeURIComponent(organizationId))
        .replace(':tenantId', encodeURIComponent(tenantId)),
      storageSourceChangeSchema, change, signal);
  },
  restoreWorkspaceStorageSource: (input: WorkspaceStorageSourceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantConfigSourceSet.method, API_ROUTES.tenantConfigSourceSet.path,
      storageSourceChangeSchema, input, signal),
  getWorkspaceStorageSource: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantStorageSource.method, API_ROUTES.tenantStorageSource.path,
      workspaceStorageSourceStatusSchema, undefined, signal),
  getOrganizationStorage: (input: { organizationId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.organizationStorage.method,
      API_ROUTES.organizationStorage.path.replace(':organizationId', encodeURIComponent(input.organizationId)),
      organizationStorageStatusSchema, undefined, signal),
  probeOrganizationStorage: (input: { organizationId: string } & OrganizationStorageConfigurationInput, signal?: AbortSignal) => {
    const { organizationId, ...configuration } = input;
    return request(options, API_ROUTES.organizationStorageProbe.method,
      API_ROUTES.organizationStorageProbe.path.replace(':organizationId', encodeURIComponent(organizationId)),
      organizationStorageProbeOutputSchema, configuration, signal);
  },
  configureOrganizationStorage: (input: { organizationId: string } & OrganizationStorageConfigureInput, signal?: AbortSignal) => {
    const { organizationId, ...configuration } = input;
    return request(options, API_ROUTES.organizationStorageConfigure.method,
      API_ROUTES.organizationStorageConfigure.path.replace(':organizationId', encodeURIComponent(organizationId)),
      organizationStorageConfigureOutputSchema, configuration, signal);
  },

  activitySummary: (input: z.input<typeof activitySummaryQuerySchema>, transport?: { apiKey?: string }) =>
    request(options, API_ROUTES.activitySummary.method, `${API_ROUTES.activitySummary.path}?${directoryQuery(input)}`, activitySummarySchema, undefined, undefined, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } }),
  memberActivity: (input: z.input<typeof memberActivityQuerySchema>, transport?: { apiKey?: string }) =>
    request(options, API_ROUTES.memberActivity.method, `${API_ROUTES.memberActivity.path}?${directoryQuery(input)}`, memberActivitySchema, undefined, undefined, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } }),
  listSalesLinks: (input: z.input<typeof salesLinkContracts.listSalesLinks.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.listSalesLinks.path, salesLinkContracts.listSalesLinks.output, undefined, signal),
  getSalesLink: (input: z.input<typeof salesLinkContracts.getSalesLink.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.getSalesLink.path.replace(':id', encodeURIComponent(input.id)), salesLinkContracts.getSalesLink.output, undefined, signal),
  createSalesLink: (input: z.input<typeof salesLinkContracts.createSalesLink.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.createSalesLink.path, salesLinkContracts.createSalesLink.output, input, signal),
  updateSalesLink: (input: z.input<typeof salesLinkContracts.updateSalesLink.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.updateSalesLink.path.replace(':id', encodeURIComponent(input.id)), salesLinkContracts.updateSalesLink.output, input, signal),
  deleteSalesLink: (input: z.input<typeof salesLinkContracts.deleteSalesLink.input>, signal?: AbortSignal) => request(options, 'DELETE', API_ROUTES.deleteSalesLink.path.replace(':id', encodeURIComponent(input.id)), salesLinkContracts.deleteSalesLink.output, input, signal),
  getPublicSalesLink: (input: z.input<typeof salesLinkContracts.getPublicSalesLink.input>, signal?: AbortSignal) => {
    const query = new URLSearchParams(input.variant?.map((value) => [SALES_LINK_VARIANT_PARAM, value]));
    if (input.currency !== undefined) query.set('currency', input.currency);
    const suffix = query.toString();
    return request(options, 'GET', `${API_ROUTES.getPublicSalesLink.path.replace(':slug', encodeURIComponent(input.slug))}${suffix === '' ? '' : `?${suffix}`}`, salesLinkContracts.getPublicSalesLink.output, undefined, signal);
  },
  directSalesLinkCheckout: ({ slug, ...input }: z.input<typeof salesLinkContracts.directSalesLinkCheckout.input> & { slug: string }, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.directSalesLinkCheckout.path.replace(':slug', encodeURIComponent(slug)), salesLinkContracts.directSalesLinkCheckout.output, input, signal),
  listSurveys: (input: z.input<typeof surveyContracts.listSurveys.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.listSurveys.path, surveyContracts.listSurveys.output, undefined, signal),
  getSurvey: (input: z.input<typeof surveyContracts.getSurvey.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.getSurvey.path.replace(':id', encodeURIComponent(input.id)), surveyContracts.getSurvey.output, undefined, signal),
  createSurvey: (input: z.input<typeof surveyContracts.createSurvey.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.createSurvey.path, surveyContracts.createSurvey.output, input, signal),
  updateSurvey: (input: z.input<typeof surveyContracts.updateSurvey.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.updateSurvey.path.replace(':id', encodeURIComponent(input.id)), surveyContracts.updateSurvey.output, input, signal),
  deleteSurvey: (input: z.input<typeof surveyContracts.deleteSurvey.input>, signal?: AbortSignal) => request(options, 'DELETE', API_ROUTES.deleteSurvey.path.replace(':id', encodeURIComponent(input.id)), surveyContracts.deleteSurvey.output, input, signal),
  getSurveyResults: (input: z.input<typeof surveyContracts.getSurveyResults.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.getSurveyResults.path.replace(':id', encodeURIComponent(input.id)) + '?' + new URLSearchParams({ ...(input.page === undefined ? {} : { page: String(input.page) }), ...(input.pageSize === undefined ? {} : { pageSize: String(input.pageSize) }) }).toString(), surveyContracts.getSurveyResults.output, undefined, signal),
  exportSurveyResponses: (input: z.input<typeof surveyContracts.exportSurveyResponses.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.exportSurveyResponses.path.replace(':id', encodeURIComponent(input.id)), surveyContracts.exportSurveyResponses.output, undefined, signal),
  getPublicSurvey: (input: z.input<typeof surveyContracts.getPublicSurvey.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.getPublicSurvey.path.replace(':slug', encodeURIComponent(input.slug)), surveyContracts.getPublicSurvey.output, undefined, signal),
  submitSurvey: (input: z.input<typeof surveyContracts.submitSurvey.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.submitSurvey.path.replace(':slug', encodeURIComponent(input.slug)), surveyContracts.submitSurvey.output, input, signal),
  previewSurveyEnding: (input: z.input<typeof surveyContracts.previewSurveyEnding.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.previewSurveyEnding.path, surveyContracts.previewSurveyEnding.output, input, signal),
  getListLayout: (input: z.input<typeof listLayoutContracts.getListLayout.input>, signal?: AbortSignal) => request(options, API_ROUTES.getListLayout.method, API_ROUTES.getListLayout.path.replace(':listId', encodeURIComponent(input.listId)), listLayoutContracts.getListLayout.output, undefined, signal, { headers: { [LIST_LAYOUT_EXPECTED_USER_HEADER]: input.expectedUserId } }),
  saveListLayout: (input: z.input<typeof listLayoutContracts.saveListLayout.input>, signal?: AbortSignal) => request(options, API_ROUTES.saveListLayout.method, API_ROUTES.saveListLayout.path.replace(':listId', encodeURIComponent(input.listId)), listLayoutContracts.saveListLayout.output, { layout: input.layout }, signal, { headers: { [LIST_LAYOUT_EXPECTED_USER_HEADER]: input.expectedUserId } }),
  resetListLayout: (input: z.input<typeof listLayoutContracts.resetListLayout.input>, signal?: AbortSignal) => request(options, API_ROUTES.resetListLayout.method, API_ROUTES.resetListLayout.path.replace(':listId', encodeURIComponent(input.listId)), listLayoutContracts.resetListLayout.output, undefined, signal, { headers: { [LIST_LAYOUT_EXPECTED_USER_HEADER]: input.expectedUserId } }),
  listMarketingSignupForms: (input: z.input<typeof marketingSignupContracts.listMarketingSignupForms.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.listMarketingSignupForms.path, marketingSignupContracts.listMarketingSignupForms.output, undefined, signal),
  getMarketingSignupForm: (input: z.input<typeof marketingSignupContracts.getMarketingSignupForm.input>, signal?: AbortSignal) => request(options, 'GET', API_ROUTES.getMarketingSignupForm.path.replace(':slug', encodeURIComponent(input.slug)), marketingSignupContracts.getMarketingSignupForm.output, undefined, signal),
  createMarketingSignupForm: (input: z.input<typeof marketingSignupContracts.createMarketingSignupForm.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.createMarketingSignupForm.path, marketingSignupContracts.createMarketingSignupForm.output, input, signal),
  updateMarketingSignupForm: (input: z.input<typeof marketingSignupContracts.updateMarketingSignupForm.input>, signal?: AbortSignal) => request(options, 'POST', API_ROUTES.updateMarketingSignupForm.path.replace(':slug', encodeURIComponent(input.slug)), marketingSignupContracts.updateMarketingSignupForm.output, input, signal),
  uploadMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.uploadMarketingContactImport.input>, signal?: AbortSignal) => {
    const form = new FormData();
    form.append('file', new Blob([input.csv], { type: 'text/csv' }), input.metadata.fileName);
    form.append('metadata', JSON.stringify(input.metadata));
    return request(options, 'POST', API_ROUTES.marketingContactImportUpload.path, marketingDirectoryContracts.uploadMarketingContactImport.output, undefined, signal, { body: form, headers: {}, multipart: true });
  },
  previewMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.previewMarketingContactImport.input>, signal?: AbortSignal) =>
    request(options, 'POST', API_ROUTES.marketingContactImportPreview.path.replace(':id', encodeURIComponent(input.importId)), marketingDirectoryContracts.previewMarketingContactImport.output, input, signal),

  listMarketingContacts: (input: z.input<typeof marketingDirectoryContracts.listMarketingContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mListMarketingContacts : API_ROUTES.listMarketingContacts;
    const path = route.path;
    return request(options, route.method, `${path}?${directoryQuery(input, ['contactId', 'importId'])}`, marketingDirectoryContracts.listMarketingContacts.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  exportMarketingContacts: (input: z.input<typeof marketingDirectoryContracts.exportMarketingContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mExportMarketingContacts : API_ROUTES.exportMarketingContacts;
    const path = route.path;
    return request(options, route.method, `${path}?${directoryQuery(input, ['contactId', 'importId'])}`, marketingDirectoryContracts.exportMarketingContacts.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  upsertMarketingContact: (input: z.input<typeof marketingDirectoryContracts.upsertMarketingContact.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mUpsertMarketingContact : API_ROUTES.upsertMarketingContact;
    const path = route.path;
    return request(options, route.method, path, marketingDirectoryContracts.upsertMarketingContact.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  getMarketingContact: (input: z.input<typeof marketingDirectoryContracts.getMarketingContact.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mGetMarketingContact : API_ROUTES.getMarketingContact;
    const path = route.path.replace(':id', encodeURIComponent(input.contactId));
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.getMarketingContact.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  updateMarketingContact: (input: z.input<typeof marketingDirectoryContracts.updateMarketingContact.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mUpdateMarketingContact : API_ROUTES.updateMarketingContact;
    const path = route.path.replace(':id', encodeURIComponent(input.contactId));
    return request(options, route.method, path, marketingDirectoryContracts.updateMarketingContact.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  archiveMarketingContact: (input: z.input<typeof marketingDirectoryContracts.archiveMarketingContact.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mArchiveMarketingContact : API_ROUTES.archiveMarketingContact;
    const path = route.path.replace(':id', encodeURIComponent(input.contactId));
    return request(options, route.method, path, marketingDirectoryContracts.archiveMarketingContact.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  restoreMarketingContact: (input: z.input<typeof marketingDirectoryContracts.restoreMarketingContact.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mRestoreMarketingContact : API_ROUTES.restoreMarketingContact;
    const path = route.path.replace(':id', encodeURIComponent(input.contactId));
    return request(options, route.method, path, marketingDirectoryContracts.restoreMarketingContact.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  listMarketingLists: (input: z.input<typeof marketingDirectoryContracts.listMarketingLists.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mListMarketingLists : API_ROUTES.listMarketingLists;
    const path = route.path;
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.listMarketingLists.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  createMarketingList: (input: z.input<typeof marketingDirectoryContracts.createMarketingList.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mCreateMarketingList : API_ROUTES.createMarketingList;
    const path = route.path;
    return request(options, route.method, path, marketingDirectoryContracts.createMarketingList.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  getMarketingList: (input: z.input<typeof marketingDirectoryContracts.getMarketingList.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mGetMarketingList : API_ROUTES.getMarketingList;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.getMarketingList.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  updateMarketingList: (input: z.input<typeof marketingDirectoryContracts.updateMarketingList.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mUpdateMarketingList : API_ROUTES.updateMarketingList;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, path, marketingDirectoryContracts.updateMarketingList.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  archiveMarketingList: (input: z.input<typeof marketingDirectoryContracts.archiveMarketingList.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mArchiveMarketingList : API_ROUTES.archiveMarketingList;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, path, marketingDirectoryContracts.archiveMarketingList.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  addMarketingListContacts: (input: z.input<typeof marketingDirectoryContracts.addMarketingListContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mAddMarketingListContacts : API_ROUTES.addMarketingListContacts;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, path, marketingDirectoryContracts.addMarketingListContacts.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  removeMarketingListContacts: (input: z.input<typeof marketingDirectoryContracts.removeMarketingListContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mRemoveMarketingListContacts : API_ROUTES.removeMarketingListContacts;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, path, marketingDirectoryContracts.removeMarketingListContacts.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  previewMarketingList: (input: z.input<typeof marketingDirectoryContracts.previewMarketingList.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mPreviewMarketingList : API_ROUTES.previewMarketingList;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, path, marketingDirectoryContracts.previewMarketingList.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  getMarketingListContacts: (input: z.input<typeof marketingDirectoryContracts.getMarketingListContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mGetMarketingListContacts : API_ROUTES.getMarketingListContacts;
    const path = route.path.replace(':id', encodeURIComponent(input.listId));
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.getMarketingListContacts.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  createMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.createMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mCreateMarketingContactImport : API_ROUTES.createMarketingContactImport;
    const path = route.path;
    return request(options, route.method, path, marketingDirectoryContracts.createMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  appendMarketingContactImportRows: (input: z.input<typeof marketingDirectoryContracts.appendMarketingContactImportRows.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mAppendMarketingContactImportRows : API_ROUTES.appendMarketingContactImportRows;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.appendMarketingContactImportRows.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  validateMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.validateMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mValidateMarketingContactImport : API_ROUTES.validateMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.validateMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  commitMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.commitMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mCommitMarketingContactImport : API_ROUTES.commitMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.commitMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  getMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.getMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mGetMarketingContactImport : API_ROUTES.getMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.getMarketingContactImport.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  getMarketingContactImportRows: (input: z.input<typeof marketingDirectoryContracts.getMarketingContactImportRows.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mGetMarketingContactImportRows : API_ROUTES.getMarketingContactImportRows;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, `${path}?${directoryQuery(input)}`, marketingDirectoryContracts.getMarketingContactImportRows.output, undefined, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  retryMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.retryMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mRetryMarketingContactImport : API_ROUTES.retryMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.retryMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  cancelMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.cancelMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mCancelMarketingContactImport : API_ROUTES.cancelMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.cancelMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  importMarketingSuppressions: (input: z.input<typeof marketingDirectoryContracts.importMarketingSuppressions.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mImportMarketingSuppressions : API_ROUTES.importMarketingSuppressions;
    const path = route.path;
    return request(options, route.method, path, marketingDirectoryContracts.importMarketingSuppressions.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  processMarketingContactImport: (input: z.input<typeof marketingDirectoryContracts.processMarketingContactImport.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mProcessMarketingContactImport : API_ROUTES.processMarketingContactImport;
    const path = route.path.replace(':id', encodeURIComponent(input.importId));
    return request(options, route.method, path, marketingDirectoryContracts.processMarketingContactImport.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },
  syncMarketingMemberContacts: (input: z.input<typeof marketingDirectoryContracts.syncMarketingMemberContacts.input>, transport?: { apiKey?: string; m2m?: boolean }, signal?: AbortSignal) => {
    const route = transport?.m2m === true || transport?.apiKey !== undefined ? API_ROUTES.m2mSyncMarketingMemberContacts : API_ROUTES.syncMarketingMemberContacts;
    const path = route.path;
    return request(options, route.method, path, marketingDirectoryContracts.syncMarketingMemberContacts.output, input, signal, transport?.apiKey === undefined ? undefined : { headers: { 'x-api-key': transport.apiKey } });
  },

  health: (signal?: AbortSignal) =>
    request(options, API_ROUTES.health.method, API_ROUTES.health.path, healthOutputSchema, undefined, signal),
  healthLive: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthLive.method, API_ROUTES.healthLive.path, healthLiveOutputSchema, undefined, signal),
  healthReady: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthReady.method, API_ROUTES.healthReady.path, healthReadyOutputSchema, undefined, signal),
  listMarketingConsentDefinitions: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingConsentDefinitions.method, API_ROUTES.marketingConsentDefinitions.path, marketingConsentDefinitionsOutputSchema, undefined, signal),
  createMarketingConsentDefinition: (input: MarketingConsentDefinitionCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingConsentDefinitionsCreate.method, API_ROUTES.marketingConsentDefinitionsCreate.path, marketingConsentDefinitionOutputSchema, input, signal),
  getMarketingConsentDefinition: (id: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingConsentDefinition.method, API_ROUTES.marketingConsentDefinition.path.replace(':id', encodeURIComponent(id)), marketingConsentDefinitionDetailOutputSchema, undefined, signal),
  updateMarketingConsentDefinition: (input: MarketingConsentDefinitionUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingConsentDefinitionUpdate.method, API_ROUTES.marketingConsentDefinitionUpdate.path, marketingConsentDefinitionDetailOutputSchema, input, signal),
  listMarketingCampaigns: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaigns.method, API_ROUTES.marketingCampaigns.path, marketingCampaignsOutputSchema, undefined, signal),
  createMarketingCampaign: (input: MarketingCampaignCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignsCreate.method, API_ROUTES.marketingCampaignsCreate.path, marketingCampaignOutputSchema, input, signal),
  scheduleMarketingCampaign: (input: MarketingCampaignScheduleInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignSchedule.method, API_ROUTES.marketingCampaignSchedule.path, marketingCampaignOutputSchema, input, signal),
  getMarketingCampaign: (id: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaign.method, API_ROUTES.marketingCampaign.path.replace(':id', encodeURIComponent(id)), marketingCampaignDetailOutputSchema, undefined, signal),
  updateMarketingCampaign: (input: MarketingCampaignUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignUpdate.method, API_ROUTES.marketingCampaignUpdate.path, marketingCampaignOutputSchema, input, signal),
  actOnMarketingCampaign: (input: MarketingCampaignActionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignAction.method, API_ROUTES.marketingCampaignAction.path, marketingCampaignOutputSchema, input, signal),
  getMarketingCampaignUncertain: (id: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignUncertain.method, API_ROUTES.marketingCampaignUncertain.path.replace(':id', encodeURIComponent(id)), marketingCampaignUncertainOutputSchema, undefined, signal),
  resolveMarketingCampaignUncertain: (input: MarketingCampaignUncertainInput, signal?: AbortSignal) => {
    const route = input.action === 'retry' ? API_ROUTES.marketingCampaignUncertainRetry : API_ROUTES.marketingCampaignUncertainResolve;
    return request(options, route.method, route.path.replace(':id', encodeURIComponent(input.campaignId)), marketingCampaignUncertainResolveOutputSchema, input, signal);
  },
  testMarketingCampaign: (input: { campaignId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignTest.method, API_ROUTES.marketingCampaignTest.path, marketingCampaignTestOutputSchema, input, signal),
  setMarketingCampaignAudience: (input: MarketingCampaignAudienceInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingCampaignAudience.method, API_ROUTES.marketingCampaignAudience.path, marketingCampaignOutputSchema, input, signal),
  previewMarketingAudience: (input: MarketingAudiencePreviewInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingAudiencePreview.method, API_ROUTES.marketingAudiencePreview.path, marketingAudiencePreviewOutputSchema, input, signal),
  listMarketingDocuments: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingDocuments.method, API_ROUTES.marketingDocuments.path, marketingDocumentsOutputSchema, undefined, signal),
  createMarketingDocument: (input: MarketingDocumentCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingDocumentsCreate.method, API_ROUTES.marketingDocumentsCreate.path, marketingDocumentDetailOutputSchema, input, signal),
  getMarketingDocument: (id: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingDocument.method, API_ROUTES.marketingDocument.path.replace(':id', encodeURIComponent(id)), marketingDocumentDetailOutputSchema, undefined, signal),
  updateMarketingDocument: (input: MarketingDocumentUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingDocumentUpdate.method, API_ROUTES.marketingDocumentUpdate.path, marketingDocumentDetailOutputSchema, input, signal),
  publishMarketingDocument: (input: MarketingDocumentPublishInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingDocumentPublish.method, API_ROUTES.marketingDocumentPublish.path, marketingDocumentDetailOutputSchema, input, signal),
  listMarketingLayouts: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingLayouts.method, API_ROUTES.marketingLayouts.path, marketingLayoutsOutputSchema, undefined, signal),
  saveMarketingLayout: (input: MarketingLayoutSaveInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingLayoutsSave.method, API_ROUTES.marketingLayoutsSave.path, marketingLayoutOutputSchema, input, signal),
  listMarketingSnsInbox: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSnsInbox.method, API_ROUTES.marketingSnsInbox.path, marketingSnsInboxOutputSchema, undefined, signal),
  retryMarketingSnsInbox: (inboxId: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSnsRetry.method, API_ROUTES.marketingSnsRetry.path, marketingSnsRetryOutputSchema, { inboxId }, signal),
  runMarketingWorker: (secret: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingWorker.method, API_ROUTES.marketingWorker.path, marketingWorkerOutputSchema, undefined, signal, { headers: { 'x-marketing-tick-secret': secret } }),
  getMarketingSesSettings: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesSettings.method, API_ROUTES.marketingSesSettings.path, marketingSesSettingsOutputSchema, undefined, signal),
  pollMarketingSesOnboarding: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesOnboarding.method, API_ROUTES.marketingSesOnboarding.path, marketingSesOnboardingStatusSchema, {}, signal),
  listMarketingSesIdentities: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesIdentities.method, API_ROUTES.marketingSesIdentities.path, marketingSesIdentitiesOutputSchema, undefined, signal),
  startMarketingSesIdentity: (input: MarketingSesIdentityStartInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesIdentityStart.method, API_ROUTES.marketingSesIdentityStart.path, marketingSesIdentityStartOutputSchema, input, signal),
  provisionMarketingSes: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesProvision.method, API_ROUTES.marketingSesProvision.path, marketingSesProvisionOutputSchema, {}, signal),
  testMarketingSesSimulator: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesSimulator.method, API_ROUTES.marketingSesSimulator.path, marketingSesSimulatorOutputSchema, {}, signal),
  getMarketingReputation: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingReputation.method, API_ROUTES.marketingReputation.path, marketingReputationOutputSchema, undefined, signal),
  updateMarketingSesSettings: (input: MarketingSesSettingsUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingSesSettingsUpdate.method, API_ROUTES.marketingSesSettingsUpdate.path, marketingSesSettingsOutputSchema, input, signal),
  listMarketingSuppressions: (signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingStaffSuppressions.method, API_ROUTES.marketingStaffSuppressions.path, marketingSuppressionsOutputSchema, undefined, signal),
  addMarketingSuppression: (input: MarketingSuppressionCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.marketingStaffSuppressionsCreate.method, API_ROUTES.marketingStaffSuppressionsCreate.path, marketingSuppressionOutputSchema, input, signal),
  listEmailSends: (input: EmailSendsQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.status !== undefined) params.set('status', input.status);
    if (input.deliveryStatus !== undefined) params.set('deliveryStatus', input.deliveryStatus);
    if (input.transport !== undefined) params.set('transport', input.transport);
    if (input.contactId !== undefined) params.set('contactId', input.contactId);
    if (input.campaignId !== undefined) params.set('campaignId', input.campaignId);
    if (input.runId !== undefined) params.set('runId', input.runId);
    if (input.sourceApp !== undefined) params.set('sourceApp', input.sourceApp);
    if (input.recipient !== undefined) params.set('recipient', input.recipient);
    if (input.search !== undefined) params.set('search', input.search);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.emailSends.method,
      suffix.length > 0 ? `${API_ROUTES.emailSends.path}?${suffix}` : API_ROUTES.emailSends.path,
      emailSendsOutputSchema,
      undefined,
      signal,
    );
  },
  listTenantSchedulerRuns: (input: SchedulerRunsQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.status !== undefined) params.set('status', input.status);
    if (input.campaignId !== undefined) params.set('campaignId', input.campaignId);
    if (input.includeIdle !== undefined) params.set('includeIdle', String(input.includeIdle));
    if (input.since !== undefined) params.set('since', input.since);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.tenantSchedulerRuns.method,
      suffix.length > 0 ? `${API_ROUTES.tenantSchedulerRuns.path}?${suffix}` : API_ROUTES.tenantSchedulerRuns.path,
      tenantSchedulerRunsOutputSchema,
      undefined,
      signal,
    );
  },
  getTenantSchedulerRun: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSchedulerRun.method,
      API_ROUTES.tenantSchedulerRun.path.replace(':id', encodeURIComponent(id)),
      tenantSchedulerRunOutputSchema,
      undefined,
      signal,
    ),
  listGlobalSchedulerRuns: (input: SchedulerRunsQueryInput, secret: string, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.status !== undefined) params.set('status', input.status);
    if (input.campaignId !== undefined) params.set('campaignId', input.campaignId);
    if (input.since !== undefined) params.set('since', input.since);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.globalSchedulerRuns.method,
      suffix.length > 0 ? `${API_ROUTES.globalSchedulerRuns.path}?${suffix}` : API_ROUTES.globalSchedulerRuns.path,
      globalSchedulerRunsOutputSchema,
      undefined,
      signal,
      { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret } },
    );
  },
  getGlobalSchedulerRun: (id: string, secret: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.globalSchedulerRun.method,
      API_ROUTES.globalSchedulerRun.path.replace(':id', encodeURIComponent(id)),
      globalSchedulerRunOutputSchema,
      undefined,
      signal,
      { headers: { [SCHEDULER_OPERATOR_SECRET_HEADER]: secret } },
    ),
  getEmailSend: (kind: 'transactional' | 'marketing', id: string, context?: EmailSendPersonContext, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (context?.contactId !== undefined) params.set('contactId', context.contactId);
    if (context?.memberId !== undefined) params.set('memberId', context.memberId);
    const path = API_ROUTES.emailSend.path
      .replace(':kind', encodeURIComponent(kind))
      .replace(':id', encodeURIComponent(id));
    return request(options, API_ROUTES.emailSend.method, params.size === 0 ? path : `${path}?${params.toString()}`, emailSendDetailOutputSchema, undefined, signal);
  },
  exportEmailSends: (input: EmailSendsExportQueryInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ format: input.format });
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.status !== undefined) params.set('status', input.status);
    if (input.deliveryStatus !== undefined) params.set('deliveryStatus', input.deliveryStatus);
    if (input.transport !== undefined) params.set('transport', input.transport);
    if (input.contactId !== undefined) params.set('contactId', input.contactId);
    if (input.campaignId !== undefined) params.set('campaignId', input.campaignId);
    if (input.runId !== undefined) params.set('runId', input.runId);
    if (input.sourceApp !== undefined) params.set('sourceApp', input.sourceApp);
    if (input.recipient !== undefined) params.set('recipient', input.recipient);
    if (input.search !== undefined) params.set('search', input.search);
    return request(
      options,
      API_ROUTES.emailSendsExport.method,
      `${API_ROUTES.emailSendsExport.path}?${params.toString()}`,
      emailSendsExportOutputSchema,
      undefined,
      signal,
    );
  },
  listMemberEmailSends: (memberId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberEmailSends.method,
      API_ROUTES.memberEmailSends.path.replace(':id', encodeURIComponent(memberId)),
      memberEmailSendsOutputSchema,
      undefined,
      signal,
    ),
  dispatchEmail: (secret: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.emailDispatch.method,
      API_ROUTES.emailDispatch.path,
      emailDispatchOutputSchema,
      undefined,
      signal,
      { body: '', headers: { [EMAIL_DISPATCH_SECRET_HEADER]: secret } },
    ),
  publicOffer: (signal?: AbortSignal, productRef?: string) =>
    request(
      options,
      API_ROUTES.publicOffer.method,
      productRef === undefined ? API_ROUTES.publicOffer.path
        : `${API_ROUTES.publicOffer.path}?productRef=${encodeURIComponent(productRef)}`,
      publicOfferOutputSchema,
      undefined,
      signal,
    ),
  publicNavigation: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicNavigation.method,
      API_ROUTES.publicNavigation.path,
      publicNavigationOutputSchema,
      undefined,
      signal,
    ),
  publicSurfaces: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicSurfaces.method,
      API_ROUTES.publicSurfaces.path,
      publicSurfacesOutputSchema,
      undefined,
      signal,
    ),
  publicCourseStructure: (courseId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicCourseStructure.method,
      API_ROUTES.publicCourseStructure.path.replace(':courseId', encodeURIComponent(courseId)),
      courseStructureOutputSchema,
      undefined,
      signal,
    ),
  publicSpaceFeed: (input: SpaceFeedGetInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const path = API_ROUTES.publicSpaceFeed.path.replace(':spaceId', encodeURIComponent(input.spaceId));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.publicSpaceFeed.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      spaceFeedOutputSchema,
      undefined,
      signal,
    );
  },
  publicSpaceThread: (input: PublicSpaceThreadGetInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicSpaceThread.method,
      API_ROUTES.publicSpaceThread.path
        .replace(':spaceId', encodeURIComponent(input.spaceId))
        .replace(':postId', encodeURIComponent(input.postId)),
      discussionOutputSchema,
      undefined,
      signal,
    ),
  publicSpaceEvents: (input: EventsBySpaceInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.scope !== undefined) params.set('scope', input.scope);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const path = API_ROUTES.publicSpaceEvents.path.replace(
      ':spaceId',
      encodeURIComponent(input.spaceId),
    );
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.publicSpaceEvents.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      eventsListOutputSchema,
      undefined,
      signal,
    );
  },
  publicSpaceEvent: (input: PublicSpaceEventInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicSpaceEvent.method,
      API_ROUTES.publicSpaceEvent.path
        .replace(':spaceId', encodeURIComponent(input.spaceId))
        .replace(':eventId', encodeURIComponent(input.eventId)),
      eventOutputSchema,
      undefined,
      signal,
    ),
  publicCheckoutSessionStatus: (sessionId: string, signal?: AbortSignal, locale?: Language) =>
    request(
      options,
      API_ROUTES.publicCheckoutSessionStatus.method,
      `${API_ROUTES.publicCheckoutSessionStatus.path}?session_id=${encodeURIComponent(sessionId)}${locale === undefined ? '' : `&locale=${locale}`}&statusVersion=2`,
      publicCheckoutSessionStatusOutputSchema,
      undefined,
      signal,
    ),
  publicPaymentConfig: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicPaymentConfig.method,
      API_ROUTES.publicPaymentConfig.path,
      publicPaymentConfigOutputSchema,
      undefined,
      signal,
    ),
  publicParcelLocker: (code: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.publicParcelLocker.method,
      API_ROUTES.publicParcelLocker.path.replace(':code', encodeURIComponent(code)),
      publicParcelLockerOutputSchema,
      undefined,
      signal,
    ),
  removeStripeTestMode: (signal?: AbortSignal) =>
    request(options, API_ROUTES.stripeTestRemove.method, API_ROUTES.stripeTestRemove.path, stripeTestRemoveOutputSchema, {}, signal),
  setStripeTestSession: (input: { enabled: boolean }, signal?: AbortSignal) =>
    request(options, API_ROUTES.stripeTestSession.method, API_ROUTES.stripeTestSession.path,
      stripeTestSessionOutputSchema, input, signal),
  mintCheckoutTestToken: (input: { productId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.checkoutTestTokenMint.method, API_ROUTES.checkoutTestTokenMint.path,
      checkoutTestTokenMintOutputSchema, input, signal),
  redeemCheckoutTestToken: (input: { token: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.checkoutTestTokenRedeem.method, API_ROUTES.checkoutTestTokenRedeem.path,
      checkoutTestTokenRedeemOutputSchema, input, signal),
  createCheckoutSession: (input: CheckoutSessionRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.checkoutSession.method,
      API_ROUTES.checkoutSession.path,
      checkoutSessionOutputSchema,
      input,
      signal,
    ),
  retireInlineCheckout: (input: CheckoutInlineRetireRequest, signal?: AbortSignal) =>
    request(options, API_ROUTES.checkoutInlineRetire.method, API_ROUTES.checkoutInlineRetire.path, checkoutInlineRetireOutputSchema, input, signal),
  validateCouponForCheckout: (input: CouponCheckoutValidationRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.couponCheckoutValidation.method,
      API_ROUTES.couponCheckoutValidation.path,
      couponCheckoutValidationOutputSchema,
      input,
      signal,
    ),
  createCartCheckoutSession: (input: CheckoutCartSessionRequest, signal?: AbortSignal) =>
    request(options, API_ROUTES.checkoutSession.method, API_ROUTES.checkoutSession.path, checkoutSessionOutputSchema, input, signal),
  validateCartCouponForCheckout: (input: CouponCartCheckoutValidationRequest, signal?: AbortSignal) =>
    request(options, API_ROUTES.couponCheckoutValidation.method, API_ROUTES.couponCheckoutValidation.path, couponCheckoutValidationOutputSchema, input, signal),
  recordTermsConsent: (input: TermsConsentRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.termsConsent.method,
      API_ROUTES.termsConsent.path,
      termsConsentOutputSchema,
      input,
      signal,
    ),
  deliverStripeWebhook: (tenantId: string, payloadRaw: string, signatureHeader: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.stripeWebhook.method,
      API_ROUTES.stripeWebhook.path.replace(':tenantId', encodeURIComponent(tenantId)),
      stripeWebhookOutputSchema,
      undefined,
      signal,
      { body: payloadRaw, headers: { 'stripe-signature': signatureHeader } },
    ),
  authConfig: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.authConfig.method,
      API_ROUTES.authConfig.path,
      authConfigOutputSchema,
      undefined,
      signal,
    ),
  resolveSignInMethods: (input: AuthResolveRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.authResolve.method,
      API_ROUTES.authResolve.path,
      authResolveOutputSchema,
      input,
      signal,
    ),
  me: (signal?: AbortSignal) =>
    request(options, API_ROUTES.me.method, API_ROUTES.me.path, meOutputSchema, undefined, signal),
  updateMyProfile: (input: MeProfileUpdateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.meProfile.method,
      API_ROUTES.meProfile.path,
      meProfileUpdateOutputSchema,
      input,
      signal,
    ),
  uploadAvatar: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
    uploadImageAsset(options, API_ROUTES.avatarUpload, API_ROUTES.avatarComplete, SESSION_IMAGE_ASSET_SCHEMAS, input, signal),
  removeAvatar: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.avatarRemove.method,
      API_ROUTES.avatarRemove.path,
      avatarRemoveOutputSchema,
      {},
      signal,
    ),
  listAccountSessions: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.accountSessions.method,
      API_ROUTES.accountSessions.path,
      accountSessionsOutputSchema,
      undefined,
      signal,
    ),
  revokeAccountSession: (input: AccountSessionRevokeInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.accountSessionRevoke.method,
      API_ROUTES.accountSessionRevoke.path,
      accountSessionRevokeOutputSchema,
      input,
      signal,
    ),
  revokeOtherAccountSessions: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.accountSessionsRevokeOthers.method,
      API_ROUTES.accountSessionsRevokeOthers.path,
      accountSessionRevokeOutputSchema,
      undefined,
      signal,
    ),
  requestAccountEmailChange: (input: AccountEmailChangeRequestInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.accountEmailChangeRequest.method,
      API_ROUTES.accountEmailChangeRequest.path,
      accountEmailChangeRequestOutputSchema,
      input,
      signal,
    ),
  confirmAccountEmailChange: (input: AccountEmailChangeConfirmInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.accountEmailChangeConfirm.method,
      API_ROUTES.accountEmailChangeConfirm.path,
      accountEmailChangeConfirmOutputSchema,
      input,
      signal,
    ),
  listMemberBillingOrders: (page = 1, pageSize = 25, signal?: AbortSignal) => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return request(
      options,
      API_ROUTES.memberBillingOrders.method,
      `${API_ROUTES.memberBillingOrders.path}?${params.toString()}`,
      memberBillingOrdersOutputSchema,
      undefined,
      signal,
    );
  },
  listTenants: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenants.method, API_ROUTES.tenants.path, tenantListOutputSchema, undefined, signal),
  createTenant: (input: TenantCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantsCreate.method,
      API_ROUTES.tenantsCreate.path,
      tenantCreateOutputSchema,
      input,
      signal,
    ),
  listProducts: (signal?: AbortSignal) =>
    request(options, API_ROUTES.products.method, API_ROUTES.products.path, productsListOutputSchema, undefined, signal),
  createProduct: (input: NewProductInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsCreate.method,
      API_ROUTES.productsCreate.path,
      productsCreateOutputSchema,
      input,
      signal,
    ),
  updateProduct: (input: ProductsUpdateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsUpdate.method,
      API_ROUTES.productsUpdate.path,
      productsUpdateOutputSchema,
      input,
      signal,
    ),
  publishProduct: (input: ProductsPublishInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsPublish.method,
      API_ROUTES.productsPublish.path,
      productsPublishOutputSchema,
      input,
      signal,
    ),
  unpublishProduct: (input: ProductsUnpublishInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsUnpublish.method,
      API_ROUTES.productsUnpublish.path,
      productsUnpublishOutputSchema,
      input,
      signal,
    ),
  listProductPrices: (productId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productPrices.method,
      API_ROUTES.productPrices.path.replace(':productId', encodeURIComponent(productId)),
      productPricesListOutputSchema,
      undefined,
      signal,
    ),
  createProductPrice: (input: ProductPriceCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productPricesCreate.method,
      API_ROUTES.productPricesCreate.path,
      productPriceCreateOutputSchema,
      input,
      signal,
    ),
  deactivateProductPrice: (input: ProductPriceDeactivateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productPriceDeactivate.method,
      API_ROUTES.productPriceDeactivate.path,
      productPriceDeactivateOutputSchema,
      input,
      signal,
    ),
  getProductStock: (productId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productStock.method,
      API_ROUTES.productStock.path.replace(':productId', encodeURIComponent(productId)),
      productStockOutputSchema,
      undefined,
      signal,
    ),
  enableProductStock: (input: ProductStockEnableInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.productStockEnable.method, API_ROUTES.productStockEnable.path, productStockWriteOutputSchema, input, signal),
  adjustProductStock: (input: ProductStockAdjustInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.productStockAdjust.method, API_ROUTES.productStockAdjust.path, productStockWriteOutputSchema, input, signal),
  setProductStockThreshold: (input: ProductStockThresholdInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.productStockThreshold.method, API_ROUTES.productStockThreshold.path, productStockWriteOutputSchema, input, signal),
  listOrders: (input: OrdersListQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.mode !== undefined) params.set('mode', input.mode);
    if (input.status !== undefined) params.set('status', input.status);
    if (input.productId !== undefined) params.set('productId', input.productId);
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.couponId !== undefined) params.set('couponId', input.couponId);
    if (input.fulfilmentStatus !== undefined) params.set('fulfilmentStatus', input.fulfilmentStatus);
    if (input.search !== undefined) params.set('search', input.search);
    if (input.source !== undefined) params.set('source', input.source);
    if (input.sourceMatch !== undefined) params.set('sourceMatch', input.sourceMatch);
    if (input.invoice !== undefined) params.set('invoice', input.invoice);
    if (input.billing !== undefined) params.set('billing', input.billing);
    if (input.invoiceRequested !== undefined) params.set('invoiceRequested', input.invoiceRequested);
    if (input.sortBy !== undefined) params.set('sortBy', input.sortBy);
    if (input.sortDirection !== undefined) params.set('sortDirection', input.sortDirection);
    if (input.page !== undefined) params.set('page', String(input.page));
    if (input.pageSize !== undefined) params.set('pageSize', String(input.pageSize));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.orders.method,
      suffix.length > 0 ? `${API_ROUTES.orders.path}?${suffix}` : API_ROUTES.orders.path,
      ordersListOutputSchema,
      undefined,
      signal,
    );
  },
  listOrderReconciliation: (
    input: OrdersReconciliationQueryInput = {},
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    if (input.minAgeMinutes !== undefined) {
      params.set('minAgeMinutes', String(input.minAgeMinutes));
    }
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.ordersReconciliation.method,
      suffix.length > 0
        ? `${API_ROUTES.ordersReconciliation.path}?${suffix}`
        : API_ROUTES.ordersReconciliation.path,
      ordersReconciliationOutputSchema,
      undefined,
      signal,
    );
  },
  listPaymentEventRejections: (
    input: PaymentEventRejectionsQueryInput = {},
    signal?: AbortSignal,
  ) => request(
    options,
    API_ROUTES.paymentEventRejections.method,
    input.limit === undefined
      ? API_ROUTES.paymentEventRejections.path
      : `${API_ROUTES.paymentEventRejections.path}?${new URLSearchParams({ limit: String(input.limit) }).toString()}`,
    paymentEventRejectionsOutputSchema,
    undefined,
    signal,
  ),
  getOrder: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.order.method,
      API_ROUTES.order.path.replace(':orderId', encodeURIComponent(id)),
      orderDetailOutputSchema,
      undefined,
      signal,
    ),
  lookupCheckoutBilling: (input: { nip: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.checkoutBillingLookup.method, API_ROUTES.checkoutBillingLookup.path, billingLookupOutputSchema, input, signal),
  lookupOrderBilling: (orderId: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.orderBillingLookup.method, API_ROUTES.orderBillingLookup.path.replace(':orderId', encodeURIComponent(orderId)), billingLookupOutputSchema, {}, signal),
  correctInvoiceBilling: (input: { orderId: string; billing: BillingData }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.orderBillingCorrection.method,
      API_ROUTES.orderBillingCorrection.path.replace(':orderId', encodeURIComponent(input.orderId)),
      orderBillingCorrectionOutputSchema,
      input.billing,
      signal,
    ),
  issueInvoice: (orderId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.invoiceIssue.method,
      API_ROUTES.invoiceIssue.path.replace(':orderId', encodeURIComponent(orderId)),
      invoiceOutputSchema,
      {},
      signal,
    ),
  sendInvoice: (orderId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.invoiceSend.method,
      API_ROUTES.invoiceSend.path.replace(':orderId', encodeURIComponent(orderId)),
      invoiceOutputSchema,
      {},
      signal,
    ),
  previewKsefInvoice: (orderId: string, signal?: AbortSignal) => request(
    options, API_ROUTES.invoicePreview.method, API_ROUTES.invoicePreview.path.replace(':orderId', encodeURIComponent(orderId)),
    invoicePreviewOutputSchema, undefined, signal,
  ),
  downloadKsefInvoicePreview: (orderId: string, signal?: AbortSignal) => request(
    options, API_ROUTES.invoicePreviewPdf.method, API_ROUTES.invoicePreviewPdf.path.replace(':orderId', encodeURIComponent(orderId)),
    invoicePreviewPdfOutputSchema, undefined, signal, { headers: {}, responseBinary: 'application/pdf' },
  ),
  refreshInvoice: (invoiceId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.invoiceRefresh.method,
      API_ROUTES.invoiceRefresh.path.replace(':invoiceId', encodeURIComponent(invoiceId)),
      invoiceOutputSchema,
      {},
      signal,
    ),
  consumerSalesSummary: (input: ConsumerSalesQuery, signal?: AbortSignal) => request(
    options, API_ROUTES.consumerSalesSummary.method,
    `${API_ROUTES.consumerSalesSummary.path}?${new URLSearchParams({ ...input, reportVersion: CONSUMER_SALES_REPORT_VERSION }).toString()}`,
    consumerSalesSummarySchema, undefined, signal,
    { headers: {}, responseHeader: { name: CONSUMER_SALES_VERSION_HEADER, minimumVersion: Number(CONSUMER_SALES_REPORT_VERSION), error: consumerSalesUpdateError() } },
  ),
  exportConsumerSales: (input: ConsumerSalesQuery, signal?: AbortSignal) => request(
    options, API_ROUTES.consumerSalesSummary.method,
    `${API_ROUTES.consumerSalesSummary.path}?${new URLSearchParams({ ...input, format: 'csv', reportVersion: CONSUMER_SALES_REPORT_VERSION }).toString()}`,
    ordersExportOutputSchema, undefined, signal,
    { headers: {}, responseFilename: `consumer-sales-${input.from}-${input.to}.csv`, responseHeader: { name: CONSUMER_SALES_VERSION_HEADER, minimumVersion: Number(CONSUMER_SALES_REPORT_VERSION), error: consumerSalesUpdateError() } },
  ),
  exportOrders: (input: OrdersExportQueryInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ format: input.format });
    if (input.status !== undefined) params.set('status', input.status);
    if (input.productId !== undefined) params.set('productId', input.productId);
    if (input.kind !== undefined) params.set('kind', input.kind);
    if (input.couponId !== undefined) params.set('couponId', input.couponId);
    if (input.fulfilmentStatus !== undefined) params.set('fulfilmentStatus', input.fulfilmentStatus);
    if (input.search !== undefined) params.set('search', input.search);
    if (input.source !== undefined) params.set('source', input.source);
    if (input.sourceMatch !== undefined) params.set('sourceMatch', input.sourceMatch);
    if (input.invoice !== undefined) params.set('invoice', input.invoice);
    if (input.billing !== undefined) params.set('billing', input.billing);
    if (input.invoiceRequested !== undefined) params.set('invoiceRequested', input.invoiceRequested);
    if (input.sortBy !== undefined) params.set('sortBy', input.sortBy);
    if (input.sortDirection !== undefined) params.set('sortDirection', input.sortDirection);
    return request(
      options,
      API_ROUTES.ordersExport.method,
      `${API_ROUTES.ordersExport.path}?${params.toString()}`,
      ordersExportOutputSchema,
      undefined,
      signal,
    );
  },
  salesSummary: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.salesSummary.method,
      API_ROUTES.salesSummary.path,
      salesSummaryOutputSchema,
      undefined,
      signal,
    ),
  listCouponStats: (input: CouponStatsQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.partnerLabel !== undefined) params.set('partnerLabel', input.partnerLabel);
    if (input.cursorCreatedAt !== undefined) params.set('cursorCreatedAt', input.cursorCreatedAt);
    if (input.cursorId !== undefined) params.set('cursorId', input.cursorId);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    if (input.since !== undefined) params.set('since', input.since);
    if (input.through !== undefined) params.set('through', input.through);
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.couponStats.method,
      suffix === '' ? API_ROUTES.couponStats.path : `${API_ROUTES.couponStats.path}?${suffix}`,
      couponStatsOutputSchema,
      undefined,
      signal,
    );
  },
  listCouponOptions: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.couponOptions.method,
      API_ROUTES.couponOptions.path,
      couponOptionsOutputSchema,
      undefined,
      signal,
    ),
  getCouponStats: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.couponStatsDetail.method,
      API_ROUTES.couponStatsDetail.path.replace(':couponId', encodeURIComponent(id)),
      couponStatsDetailOutputSchema,
      undefined,
      signal,
    ),
  createCoupon: (input: CouponCreateRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.couponsCreate.method,
      API_ROUTES.couponsCreate.path,
      couponOutputSchema,
      input,
      signal,
    ),
  archiveCoupon: (input: CouponArchiveRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.couponArchive.method,
      API_ROUTES.couponArchive.path,
      couponOutputSchema,
      input,
      signal,
    ),
  exportCouponStats: (input: CouponStatsExportQueryInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ format: input.format });
    if (input.partnerLabel !== undefined) params.set('partnerLabel', input.partnerLabel);
    if (input.since !== undefined) params.set('since', input.since);
    if (input.through !== undefined) params.set('through', input.through);
    return request(
      options,
      API_ROUTES.couponStatsExport.method,
      `${API_ROUTES.couponStatsExport.path}?${params.toString()}`,
      couponStatsExportOutputSchema,
      undefined,
      signal,
    );
  },
  simulateSubscriptionCycle: (input: SubscriptionSimulateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.devSubscriptionSimulateCycle.method,
      API_ROUTES.devSubscriptionSimulateCycle.path,
      subscriptionSimulateOutputSchema,
      input,
      signal,
    ),
  simulateSubscriptionFailure: (input: SubscriptionSimulateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.devSubscriptionSimulateFailure.method,
      API_ROUTES.devSubscriptionSimulateFailure.path,
      subscriptionSimulateOutputSchema,
      input,
      signal,
    ),
  memberNavigation: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberNavigation.method,
      API_ROUTES.memberNavigation.path,
      memberNavigationOutputSchema,
      undefined,
      signal,
    ),
  memberHomeFeed: (input: MemberHomeFeedGetInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.memberHomeFeed.method,
      suffix.length > 0 ? `${API_ROUTES.memberHomeFeed.path}?${suffix}` : API_ROUTES.memberHomeFeed.path,
      memberHomeFeedOutputSchema,
      undefined,
      signal,
    );
  },
  myProducts: (signal?: AbortSignal) =>
    request(options, API_ROUTES.myProducts.method, API_ROUTES.myProducts.path, myProductsOutputSchema, undefined, signal),
  exportMyData: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberDataExport.method,
      API_ROUTES.memberDataExport.path,
      memberDataExportOutputSchema,
      undefined,
      signal,
    ),
  getMyErasureRequest: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberErasureRequest.method,
      API_ROUTES.memberErasureRequest.path,
      memberErasureRequestOutputSchema,
      undefined,
      signal,
    ),
  requestMyErasure: (input: MemberErasureRequestCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberErasureRequestCreate.method,
      API_ROUTES.memberErasureRequestCreate.path,
      memberErasureRequestMutationOutputSchema,
      input,
      signal,
    ),
  cancelMyErasureRequest: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberErasureRequestCancel.method,
      API_ROUTES.memberErasureRequestCancel.path,
      memberErasureRequestMutationOutputSchema,
      undefined,
      signal,
    ),
  listErasureRequests: (
    input: MemberErasureRequestsQueryInput,
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams();
    if (input.status !== undefined) query.set('status', input.status);
    const suffix = query.size === 0 ? '' : `?${query.toString()}`;
    return request(
      options,
      API_ROUTES.memberErasureRequests.method,
      `${API_ROUTES.memberErasureRequests.path}${suffix}`,
      memberErasureRequestsOutputSchema,
      undefined,
      signal,
    );
  },
  rejectErasureRequest: (
    requestId: string,
    note: string,
    signal?: AbortSignal,
  ) =>
    request(
      options,
      API_ROUTES.memberErasureReject.method,
      API_ROUTES.memberErasureReject.path.replace(
        ':requestId',
        encodeURIComponent(requestId),
      ),
      memberErasureRequestMutationOutputSchema,
      { note },
      signal,
    ),
  listMembers: (signal?: AbortSignal) =>
    request(options, API_ROUTES.members.method, API_ROUTES.members.path, membersListOutputSchema, undefined, signal),
  createMember: (input: MemberCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.memberCreate.method, API_ROUTES.memberCreate.path, memberCreateOutputSchema, input, signal),
  setMemberBanned: (input: MemberBanInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberBan.method,
      API_ROUTES.memberBan.path,
      memberBanOutputSchema,
      input,
      signal,
    ),
  changeMemberEmail: (input: MemberEmailReassignmentInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.memberEmailChange.method, API_ROUTES.memberEmailChange.path, memberEmailChangedSchema, input, signal),
  transferMemberAccess: (input: MemberEmailReassignmentInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.memberAccessTransfer.method, API_ROUTES.memberAccessTransfer.path, memberAccessTransferredSchema, input, signal),
  exportMembers: (format: MemberExportFormat, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.membersExport.method,
      `${API_ROUTES.membersExport.path}?format=${encodeURIComponent(format)}`,
      membersExportOutputSchema,
      undefined,
      signal,
    ),
  removeMember: (input: MemberRemoveInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberRemove.method,
      API_ROUTES.memberRemove.path.replace(':memberId', encodeURIComponent(input.memberId)),
      memberRemoveOutputSchema,
      undefined,
      signal,
    ),
  listMemberGrants: (memberId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberGrants.method,
      API_ROUTES.memberGrants.path.replace(':memberId', encodeURIComponent(memberId)),
      memberGrantsOutputSchema,
      undefined,
      signal,
    ),
  subscriptionCancelPreview: (subscriptionId: string, selection: CancellationSelection | 'now' | 'period_end', signal?: AbortSignal) => {
    const query = typeof selection === 'string' ? { kind: 'cancel', timing: selection } : selection;
    const parameters = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) parameters.set(key, value);
    return request(options, 'GET', `${API_ROUTES.subscriptionCancelPreview.path.replace(':subscriptionId', encodeURIComponent(subscriptionId))}?${parameters}`, subscriptionCancellationContracts.preview.output, undefined, signal);
  },
  createSubscriptionCancellation: (subscriptionId: string, input: z.input<typeof subscriptionCancellationContracts.create.input>, signal?: AbortSignal) =>
    request(options, 'POST', API_ROUTES.subscriptionCancellationCreate.path.replace(':subscriptionId', encodeURIComponent(subscriptionId)), subscriptionCancellationContracts.create.output, input, signal),
  subscriptionCancellations: (subscriptionId: string, before?: string, signal?: AbortSignal) =>
    request(options, 'GET', `${API_ROUTES.subscriptionCancellations.path.replace(':subscriptionId', encodeURIComponent(subscriptionId))}${before === undefined ? '' : `?before=${encodeURIComponent(before)}`}`, subscriptionCancellationContracts.history.output, undefined, signal),
  memberCommerce: (memberId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberCommerce.method,
      API_ROUTES.memberCommerce.path.replace(':memberId', encodeURIComponent(memberId)),
      memberCommerceOutputSchema,
      undefined,
      signal,
    ),
  startImpersonation: (input: ImpersonationStartRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.impersonationStart.method,
      API_ROUTES.impersonationStart.path,
      impersonationStartOutputSchema,
      input,
      signal,
    ),
  stopImpersonation: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.impersonationStop.method,
      API_ROUTES.impersonationStop.path,
      impersonationStopOutputSchema,
      {},
      signal,
    ),
  tenantAuditEvents: (input: TenantAuditEventsQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.tenantAuditEvents.method,
      suffix.length > 0
        ? `${API_ROUTES.tenantAuditEvents.path}?${suffix}`
        : API_ROUTES.tenantAuditEvents.path,
      tenantAuditEventsOutputSchema,
      undefined,
      signal,
    );
  },
  memberTimeline: (memberId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberTimeline.method,
      API_ROUTES.memberTimeline.path.replace(':memberId', encodeURIComponent(memberId)),
      memberTimelineOutputSchema,
      undefined,
      signal,
    ),
  memberLearningSummary: (memberId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberLearningSummary.method,
      API_ROUTES.memberLearningSummary.path.replace(':memberId', encodeURIComponent(memberId)),
      memberLearningSummaryOutputSchema,
      undefined,
      signal,
    ),
  resetMemberProgress: (input: MemberProgressResetInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberProgressReset.method,
      API_ROUTES.memberProgressReset.path.replace(':memberId', encodeURIComponent(input.memberId)),
      memberProgressResetOutputSchema,
      { courseId: input.courseId },
      signal,
    ),
  grantProductToMember: (input: GrantCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.grantsCreate.method,
      API_ROUTES.grantsCreate.path,
      grantCreateOutputSchema,
      input,
      signal,
    ),
  revokeGrant: (input: GrantRevokeInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.grantRevoke.method,
      API_ROUTES.grantRevoke.path.replace(':grantId', encodeURIComponent(input.grantId)),
      grantRevokeOutputSchema,
      undefined,
      signal,
    ),
  simulatePurchase: (input: SimulatePurchaseInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.devSimulatePurchase.method,
      API_ROUTES.devSimulatePurchase.path,
      simulatePurchaseOutputSchema,
      input,
      signal,
    ),
  devMagicLink: (email: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.devMagicLink.method,
      `${API_ROUTES.devMagicLink.path}?email=${encodeURIComponent(email)}`,
      devMagicLinkOutputSchema,
      undefined,
      signal,
    ),
  devEmail: (to: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.devEmail.method,
      `${API_ROUTES.devEmail.path}?to=${encodeURIComponent(to)}`,
      devEmailOutputSchema,
      undefined,
      signal,
    ),
  updateProductAccessItems: (input: ProductsAccessItemsInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsAccessItems.method,
      API_ROUTES.productsAccessItems.path,
      productsAccessItemsOutputSchema,
      input,
      signal,
    ),
  listProductAccessIssues: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productsAccessIssues.method,
      API_ROUTES.productsAccessIssues.path,
      productsAccessIssuesOutputSchema,
      undefined,
      signal,
    ),
  listCourses: (signal?: AbortSignal, query?: { archived?: boolean }) =>
    request(options, API_ROUTES.courses.method, `${API_ROUTES.courses.path}${query?.archived === true ? '?archived=true' : ''}`, coursesListOutputSchema, undefined, signal),
  archiveCourse: (input: { courseId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.coursesArchive.method, API_ROUTES.coursesArchive.path, courseOutputSchema, input, signal),
  restoreCourse: (input: { courseId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.coursesRestore.method, API_ROUTES.coursesRestore.path, courseOutputSchema, input, signal),
  deleteProductDraft: (input: { productId: string }, signal?: AbortSignal) =>
    request(options, API_ROUTES.productsDelete.method, API_ROUTES.productsDelete.path, productDeleteOutputSchema, input, signal),
  createCourse: (input: CourseCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.coursesCreate.method, API_ROUTES.coursesCreate.path, courseOutputSchema, input, signal),
  updateCourse: (input: CourseUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.coursesUpdate.method, API_ROUTES.coursesUpdate.path, courseOutputSchema, input, signal),
  listContentHistory: (
    input: { courseId: string; limit?: number },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ courseId: input.courseId });
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    return request(
      options,
      API_ROUTES.coursesHistory.method,
      `${API_ROUTES.coursesHistory.path}?${params.toString()}`,
      contentHistoryOutputSchema,
      undefined,
      signal,
    );
  },
  staffLessonHistory: (lessonId: string, offset = 0, signal?: AbortSignal, limit?: number) =>
    request(options, API_ROUTES.coursesHistory.method, `${API_ROUTES.coursesHistory.path}?lessonId=${encodeURIComponent(lessonId)}&offset=${offset}${limit === undefined ? '' : `&limit=${limit}`}`, contentHistoryOutputSchema, undefined, signal),
  markLessonEdition: (input: MarkLessonEditionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.lessonEditionMark.method, API_ROUTES.lessonEditionMark.path, lessonEditionOutputSchema, input, signal),
  unmarkLessonEdition: (input: UnmarkLessonEditionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.lessonEditionUnmark.method, API_ROUTES.lessonEditionUnmark.path, lessonEditionUnmarkOutputSchema, input, signal),
  getContentVersion: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.coursesHistoryVersion.method,
      `${API_ROUTES.coursesHistoryVersion.path}?id=${encodeURIComponent(id)}`,
      contentVersionOutputSchema,
      undefined,
      signal,
    ),
  restoreContentVersion: (input: ContentVersionRestoreInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.coursesHistoryRestore.method,
      API_ROUTES.coursesHistoryRestore.path,
      contentVersionRestoreOutputSchema,
      input,
      signal,
    ),
  listModules: (signal?: AbortSignal) =>
    request(options, API_ROUTES.modules.method, API_ROUTES.modules.path, modulesListOutputSchema, undefined, signal),
  createModule: (input: ModuleCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.modulesCreate.method, API_ROUTES.modulesCreate.path, moduleOutputSchema, input, signal),
  updateModule: (input: ModuleUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.modulesUpdate.method, API_ROUTES.modulesUpdate.path, moduleOutputSchema, input, signal),
  attachModuleToCourse: (input: ModuleAttachInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.modulesAttach.method, API_ROUTES.modulesAttach.path, moduleOutputSchema, input, signal),
  detachModuleFromCourse: (input: ModuleDetachInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.modulesDetach.method, API_ROUTES.modulesDetach.path, moduleOutputSchema, input, signal),
  listLessons: (signal?: AbortSignal) =>
    request(options, API_ROUTES.lessons.method, API_ROUTES.lessons.path, lessonsListOutputSchema, undefined, signal),
  createLesson: (input: LessonCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.lessonsCreate.method, API_ROUTES.lessonsCreate.path, lessonOutputSchema, input, signal),
  updateLesson: (input: LessonUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.lessonsUpdate.method, API_ROUTES.lessonsUpdate.path, lessonOutputSchema, input, signal),
  lessonReferences: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.lessonReferences.method,
      `${API_ROUTES.lessonReferences.path}?id=${encodeURIComponent(lessonId)}`,
      lessonReferencesOutputSchema,
      undefined,
      signal,
    ),
  deleteLesson: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.lessonsDelete.method,
      API_ROUTES.lessonsDelete.path.replace(':lessonId', encodeURIComponent(lessonId)),
      lessonDeleteOutputSchema,
      undefined,
      signal,
    ),
  listLessonAttachments: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.lessonAttachments.method,
      API_ROUTES.lessonAttachments.path.replace(':lessonId', encodeURIComponent(lessonId)),
      lessonAttachmentsOutputSchema,
      undefined,
      signal,
    ),
  uploadLessonAttachment: async (input: LessonAttachmentFileUpload, signal?: AbortSignal) => {
    return uploadPresignedStorageAsset(
      input,
      options.fetchImpl ?? fetch,
      () => request(
        options,
        API_ROUTES.lessonAttachmentUpload.method,
        API_ROUTES.lessonAttachmentUpload.path.replace(':lessonId', encodeURIComponent(input.lessonId)),
        lessonAttachmentUploadOutputSchema,
        { fileName: input.fileName, contentType: input.contentType, sizeBytes: input.sizeBytes },
        signal,
      ),
      (started) => started.upload,
      (started) => request(
        options,
        API_ROUTES.lessonAttachmentComplete.method,
        API_ROUTES.lessonAttachmentComplete.path
          .replace(':lessonId', encodeURIComponent(input.lessonId))
          .replace(':attachmentId', encodeURIComponent(started.attachment.id)),
        lessonAttachmentCompleteOutputSchema,
        {},
        signal,
      ),
      signal,
    );
  },
  deleteLessonAttachment: (input: { lessonId: string; attachmentId: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.lessonAttachmentDelete.method,
      API_ROUTES.lessonAttachmentDelete.path
        .replace(':lessonId', encodeURIComponent(input.lessonId))
        .replace(':attachmentId', encodeURIComponent(input.attachmentId)),
      lessonAttachmentDeleteOutputSchema,
      undefined,
      signal,
    ),
  listDownloadCopies: (query: { cursor?: string | undefined; memberId?: string | undefined; orderId?: string | undefined; productId?: string | undefined; copyIdentifier?: string | undefined }, signal?: AbortSignal) =>
    request(options, API_ROUTES.downloadCopies.method,
      `${API_ROUTES.downloadCopies.path}?${new URLSearchParams(Object.entries(query).flatMap(([key, value]) => value === undefined ? [] : [[key, value]])).toString()}`,
      downloadCopiesOutputSchema, undefined, signal),

  listProductDownloadAssets: (productId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productDownloadAssets.method,
      API_ROUTES.productDownloadAssets.path.replace(':productId', encodeURIComponent(productId)),
      productDownloadAssetsOutputSchema,
      undefined,
      signal,
    ),
  uploadProductDownload: async (input: ProductDownloadFileUpload, signal?: AbortSignal) => {
    return uploadPresignedStorageAsset(
      input,
      options.fetchImpl ?? fetch,
      () => request(
        options,
        API_ROUTES.productDownloadUpload.method,
        API_ROUTES.productDownloadUpload.path.replace(':productId', encodeURIComponent(input.productId)),
        productDownloadUploadOutputSchema,
        { fileName: input.fileName, contentType: input.contentType, sizeBytes: input.sizeBytes, replacesAssetId: input.replacesAssetId },
        signal,
      ),
      (started) => started.upload,
      (started) => request(
        options,
        API_ROUTES.productDownloadComplete.method,
        API_ROUTES.productDownloadComplete.path
          .replace(':productId', encodeURIComponent(input.productId))
          .replace(':assetId', encodeURIComponent(started.asset.id)),
        productDownloadCompleteOutputSchema,
        { replacesAssetId: input.replacesAssetId, versionNote: input.versionNote },
        signal,
      ),
      signal,
    );
  },
  uploadCourseCover: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
    uploadImageAsset(options, API_ROUTES.courseCoverUpload, API_ROUTES.courseCoverComplete, SESSION_IMAGE_ASSET_SCHEMAS, input, signal),
  uploadProductCover: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
    uploadImageAsset(options, API_ROUTES.productCoverUpload, API_ROUTES.productCoverComplete, SESSION_IMAGE_ASSET_SCHEMAS, input, signal),
  uploadProductImage: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
    uploadImageAsset(options, API_ROUTES.productImageUpload, API_ROUTES.productImageComplete, SESSION_IMAGE_ASSET_SCHEMAS, input, signal),
  uploadBrandingAsset: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
    uploadImageAsset(options, API_ROUTES.brandingAssetUpload, API_ROUTES.brandingAssetComplete, SESSION_IMAGE_ASSET_SCHEMAS, input, signal),
  deleteProductDownload: (input: { productId: string; assetId: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.productDownloadDelete.method,
      API_ROUTES.productDownloadDelete.path
        .replace(':productId', encodeURIComponent(input.productId))
        .replace(':assetId', encodeURIComponent(input.assetId)),
      productDownloadDeleteOutputSchema,
      undefined,
      signal,
    ),
  studentCourses: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentCourses.method,
      API_ROUTES.studentCourses.path,
      studentCoursesOutputSchema,
      undefined,
      signal,
    ),
  studentCourseStructure: (courseId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentCourseStructure.method,
      API_ROUTES.studentCourseStructure.path.replace(':courseId', encodeURIComponent(courseId)),
      courseStructureOutputSchema,
      undefined,
      signal,
    ),
  studentLessonEditions: (lessonId: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.studentLessonEditions.method, API_ROUTES.studentLessonEditions.path.replace(':lessonId', encodeURIComponent(lessonId)), lessonEditionsOutputSchema, undefined, signal),
  studentLessonEdition: (lessonId: string, number: string, signal?: AbortSignal) =>
    request(options, API_ROUTES.studentLessonEdition.method, API_ROUTES.studentLessonEdition.path.replace(':lessonId', encodeURIComponent(lessonId)).replace(':number', encodeURIComponent(number)), studentLessonOutputSchema, undefined, signal),
  studentLesson: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLesson.method,
      API_ROUTES.studentLesson.path.replace(':lessonId', encodeURIComponent(lessonId)),
      studentLessonOutputSchema,
      undefined,
      signal,
    ),
  studentLessonPlayback: (lessonId: string, signal?: AbortSignal, editionNumber?: string) =>
    request(
      options,
      API_ROUTES.studentLessonPlayback.method,
      API_ROUTES.studentLessonPlayback.path.replace(':lessonId', encodeURIComponent(lessonId)) + (editionNumber === undefined ? '' : `?edition=${encodeURIComponent(editionNumber)}`),
      studentLessonPlaybackOutputSchema,
      undefined,
      signal,
    ),
  studentLessonAttachments: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLessonAttachments.method,
      API_ROUTES.studentLessonAttachments.path.replace(':lessonId', encodeURIComponent(lessonId)),
      lessonAttachmentsOutputSchema,
      undefined,
      signal,
    ),
  completeLesson: (input: LessonCompleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLessonComplete.method,
      API_ROUTES.studentLessonComplete.path,
      progressOutputSchema,
      input,
      signal,
    ),
  uncompleteLesson: (input: LessonUncompleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLessonUncomplete.method,
      API_ROUTES.studentLessonUncomplete.path,
      progressOutputSchema,
      input,
      signal,
    ),
  nextLesson: (lessonId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLessonNext.method,
      `${API_ROUTES.studentLessonNext.path}?lessonId=${encodeURIComponent(lessonId)}`,
      nextLessonOutputSchema,
      undefined,
      signal,
    ),
  updateLastViewed: (input: LastViewedInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentLastViewed.method,
      API_ROUTES.studentLastViewed.path,
      progressOutputSchema,
      input,
      signal,
    ),
  studentProgress: (courseId: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.studentProgress.method,
      `${API_ROUTES.studentProgress.path}?courseId=${encodeURIComponent(courseId)}`,
      progressOutputSchema,
      undefined,
      signal,
    ),
  createPost: (input: PostCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.postsCreate.method, API_ROUTES.postsCreate.path, postOutputSchema, input, signal),
  pinPost: (input: PostPinInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.postsPin.method,
      API_ROUTES.postsPin.path,
      postPinOutputSchema,
      input,
      signal,
    ),
  reportPost: (input: PostReportInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.postsReport.method,
      API_ROUTES.postsReport.path,
      postReportOutputSchema,
      input,
      signal,
    ),
  listReports: (input: ReportsListInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.status !== undefined) params.set('status', input.status);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return request(
      options,
      API_ROUTES.reports.method,
      `${API_ROUTES.reports.path}${query}`,
      reportsListOutputSchema,
      undefined,
      signal,
    );
  },
  resolveReport: (input: ReportResolveInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.reportResolve.method,
      API_ROUTES.reportResolve.path,
      reportResolveOutputSchema,
      input,
      signal,
    ),
  listDmReports: (input: DmReportsListInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.status !== undefined) params.set('status', input.status);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return request(
      options,
      API_ROUTES.dmReports.method,
      `${API_ROUTES.dmReports.path}${query}`,
      dmReportsListOutputSchema,
      undefined,
      signal,
    );
  },
  resolveDmReport: (input: DmReportResolveInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.dmReportResolve.method,
      API_ROUTES.dmReportResolve.path,
      dmReportResolveOutputSchema,
      input,
      signal,
    ),
  updatePost: (input: PostUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.postsUpdate.method, API_ROUTES.postsUpdate.path, postOutputSchema, input, signal),
  purgePost: (input: PostDeleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.postsPurge.method,
      API_ROUTES.postsPurge.path.replace(':postId', encodeURIComponent(input.id)),
      postPurgeOutputSchema,
      undefined,
      signal,
    ),
  deletePost: (input: PostDeleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.postsDelete.method,
      API_ROUTES.postsDelete.path.replace(':postId', encodeURIComponent(input.id)),
      postOutputSchema,
      undefined,
      signal,
    ),
  discussion: (input: DiscussionGetInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ contextKind: input.contextKind, contextId: input.contextId });
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    return request(
      options,
      API_ROUTES.discussion.method,
      `${API_ROUTES.discussion.path}?${params.toString()}`,
      discussionOutputSchema,
      undefined,
      signal,
    );
  },
  discussionThread: (input: DiscussionThreadGetInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ contextKind: input.contextKind, contextId: input.contextId });
    return request(
      options,
      API_ROUTES.discussionThread.method,
      `${API_ROUTES.discussionThread.path.replace(':postId', encodeURIComponent(input.postId))}?${params.toString()}`,
      discussionOutputSchema,
      undefined,
      signal,
    );
  },
  subscribeThread: (input: { rootPostId: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.threadSubscribe.method,
      API_ROUTES.threadSubscribe.path,
      threadSubscriptionOutputSchema,
      input,
      signal,
    ),
  muteThread: (input: { rootPostId: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.threadMute.method,
      API_ROUTES.threadMute.path,
      threadSubscriptionOutputSchema,
      input,
      signal,
    ),
  searchPosts: (input: PostsSearchInput, signal?: AbortSignal) => {
    const params = new URLSearchParams({ query: input.query });
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    for (const lessonId of input.lessonIds ?? []) params.append('lessonId', lessonId);
    for (const spaceId of input.spaceIds ?? []) params.append('spaceId', spaceId);
    return request(
      options,
      API_ROUTES.postsSearch.method,
      `${API_ROUTES.postsSearch.path}?${params.toString()}`,
      postsSearchOutputSchema,
      undefined,
      signal,
    );
  },
  reactToPost: (input: PostReactInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.postsReact.method, API_ROUTES.postsReact.path, postReactOutputSchema, input, signal),
  unreactToPost: (input: PostReactInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.postsUnreact.method,
      API_ROUTES.postsUnreact.path,
      postReactOutputSchema,
      input,
      signal,
    ),
  listSpaces: (signal?: AbortSignal) =>
    request(options, API_ROUTES.spaces.method, API_ROUTES.spaces.path, spacesListOutputSchema, undefined, signal),
  listStaffSpaces: (signal?: AbortSignal) =>
    request(options, API_ROUTES.spacesStaff.method, API_ROUTES.spacesStaff.path, staffSpacesListOutputSchema, undefined, signal),
  archiveSpace: (input: SpaceArchiveInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.spacesArchive.method, API_ROUTES.spacesArchive.path, spaceOutputSchema, input, signal),
  createSpace: (input: SpaceCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.spacesCreate.method, API_ROUTES.spacesCreate.path, spaceOutputSchema, input, signal),
  updateSpace: (input: SpaceUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.spacesUpdate.method, API_ROUTES.spacesUpdate.path, spaceOutputSchema, input, signal),
  deleteSpace: (input: SpaceDeleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.spacesDelete.method,
      API_ROUTES.spacesDelete.path.replace(':spaceId', encodeURIComponent(input.id)),
      spaceDeleteOutputSchema,
      undefined,
      signal,
    ),
  spaceFeed: (input: SpaceFeedGetInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const path = API_ROUTES.spaceFeed.path.replace(':spaceId', encodeURIComponent(input.spaceId));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.spaceFeed.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      spaceFeedOutputSchema,
      undefined,
      signal,
    );
  },
  followSpace: (input: SpaceFollowInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.spaceFollow.method, API_ROUTES.spaceFollow.path, spaceFollowOutputSchema, input, signal),
  unfollowSpace: (input: SpaceFollowInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.spaceUnfollow.method,
      API_ROUTES.spaceUnfollow.path,
      spaceFollowOutputSchema,
      input,
      signal,
    ),
  markSpaceSeen: (input: SpaceSeenInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.spaceSeen.method,
      API_ROUTES.spaceSeen.path.replace(':spaceId', encodeURIComponent(input.spaceId)),
      spaceSeenOutputSchema,
      undefined,
      signal,
    ),
  listSpaceEvents: (input: EventsBySpaceInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.scope !== undefined) params.set('scope', input.scope);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const path = API_ROUTES.eventsBySpace.path.replace(
      ':spaceId',
      encodeURIComponent(input.spaceId),
    );
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.eventsBySpace.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      eventsListOutputSchema,
      undefined,
      signal,
    );
  },
  listUpcomingEvents: (input: MemberUpcomingEventsInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.memberUpcomingEvents.method,
      suffix.length > 0
        ? `${API_ROUTES.memberUpcomingEvents.path}?${suffix}`
        : API_ROUTES.memberUpcomingEvents.path,
      memberUpcomingEventsOutputSchema,
      undefined,
      signal,
    );
  },
  getEvent: (input: EventRefInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventGet.method,
      API_ROUTES.eventGet.path.replace(':eventId', encodeURIComponent(input.eventId)),
      eventOutputSchema,
      undefined,
      signal,
    ),
  getEventIcs: (input: EventRefInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventIcs.method,
      API_ROUTES.eventIcs.path.replace(':eventId', encodeURIComponent(input.eventId)),
      eventIcsOutputSchema,
      undefined,
      signal,
    ),
  createEvent: (input: EventCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventsCreate.method,
      API_ROUTES.eventsCreate.path,
      eventOutputSchema,
      input,
      signal,
    ),
  updateEvent: (input: EventUpdateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventsUpdate.method,
      API_ROUTES.eventsUpdate.path,
      eventOutputSchema,
      input,
      signal,
    ),
  deleteEvent: (input: EventRefInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventsDelete.method,
      API_ROUTES.eventsDelete.path.replace(':eventId', encodeURIComponent(input.eventId)),
      eventDeleteOutputSchema,
      undefined,
      signal,
    ),
  rsvpEvent: (input: EventRsvpInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.eventRsvp.method,
      API_ROUTES.eventRsvp.path,
      eventOutputSchema,
      input,
      signal,
    ),
  listNotifications: (input: NotificationsListInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    if (input.unread !== undefined) params.set('unread', String(input.unread));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.notifications.method,
      suffix.length > 0 ? `${API_ROUTES.notifications.path}?${suffix}` : API_ROUTES.notifications.path,
      notificationsListOutputSchema,
      undefined,
      signal,
    );
  },
  markNotificationRead: (input: NotificationReadInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.notificationRead.method,
      API_ROUTES.notificationRead.path,
      notificationReadOutputSchema,
      input,
      signal,
    ),
  markAllNotificationsRead: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.notificationsReadAll.method,
      API_ROUTES.notificationsReadAll.path,
      notificationsReadAllOutputSchema,
      {},
      signal,
    ),
  unreadNotificationCount: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.notificationsUnread.method,
      API_ROUTES.notificationsUnread.path,
      notificationsUnreadOutputSchema,
      undefined,
      signal,
    ),
  listConversations: (input: MessagesListInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.messagesList.method,
      suffix.length > 0 ? `${API_ROUTES.messagesList.path}?${suffix}` : API_ROUTES.messagesList.path,
      messagesListOutputSchema,
      undefined,
      signal,
    );
  },
  getConversation: (input: MessagesThreadInput, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const path = API_ROUTES.messagesThread.path.replace(
      ':conversationId',
      encodeURIComponent(input.conversationId),
    );
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.messagesThread.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      messagesThreadOutputSchema,
      undefined,
      signal,
    );
  },
  startConversation: (input: MessagesStartInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesStart.method,
      API_ROUTES.messagesStart.path,
      messagesStartOutputSchema,
      input,
      signal,
    ),
  sendMessage: (input: MessagesSendInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesSend.method,
      API_ROUTES.messagesSend.path,
      messagesSendOutputSchema,
      input,
      signal,
    ),
  markConversationRead: (input: MessagesReadInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesRead.method,
      API_ROUTES.messagesRead.path,
      messagesReadOutputSchema,
      input,
      signal,
    ),
  unreadMessageCount: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesUnread.method,
      API_ROUTES.messagesUnread.path,
      messagesUnreadOutputSchema,
      undefined,
      signal,
    ),
  blockConversationParticipant: (input: MessagesBlockInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesBlock.method,
      API_ROUTES.messagesBlock.path,
      messagesBlockOutputSchema,
      input,
      signal,
    ),
  unblockConversationParticipant: (input: MessagesBlockInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesUnblock.method,
      API_ROUTES.messagesUnblock.path,
      messagesBlockOutputSchema,
      input,
      signal,
    ),
  reportConversation: (input: DmReportInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.messagesReport.method,
      API_ROUTES.messagesReport.path,
      dmReportOutputSchema,
      input,
      signal,
    ),
  devGrant: (input: DevGrantInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.devGrant.method, API_ROUTES.devGrant.path, devGrantOutputSchema, input, signal),
  listApiKeys: (signal?: AbortSignal) =>
    request(options, API_ROUTES.apiKeys.method, API_ROUTES.apiKeys.path, apiKeysListOutputSchema, undefined, signal),
  listApiKeyImportAudit: (input: ApiKeyImportAuditQuery, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    const path = API_ROUTES.apiKeyImportAudit.path.replace(':id', encodeURIComponent(input.id));
    return request(
      options,
      API_ROUTES.apiKeyImportAudit.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      apiKeyImportAuditOutputSchema,
      undefined,
      signal,
    );
  },
  createApiKey: (input: ApiKeyCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysCreate.method,
      API_ROUTES.apiKeysCreate.path,
      apiKeyCreateOutputSchema,
      input,
      signal,
    ),
  revokeApiKey: (input: ApiKeyRevokeInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeyRevoke.method,
      API_ROUTES.apiKeyRevoke.path.replace(':id', encodeURIComponent(input.id)),
      apiKeyRevokeOutputSchema,
      undefined,
      signal,
    ),
  listSignInClients: (input: ListSignInClientsInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const query = params.toString();
    const { path, method } = API_ROUTES.signInClients;
    return request(options, method, query === '' ? path : `${path}?${query}`, signInClientPageSchema, undefined, signal);
  },
  createSignInClient: (input: CreateSignInClientInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.signInClientCreate.method,
      API_ROUTES.signInClientCreate.path,
      signInClientCredentialSchema,
      input,
      signal,
    ),
  rotateSignInClientSecret: ({ id, ...input }: RotateSignInClientSecretInput & { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.signInClientRotateSecret.method,
      API_ROUTES.signInClientRotateSecret.path.replace(':id', encodeURIComponent(id)),
      signInClientCredentialSchema,
      input,
      signal,
    ),
  disableSignInClient: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.signInClientDisable.method,
      API_ROUTES.signInClientDisable.path.replace(':id', encodeURIComponent(input.id)),
      signInClientDisableOutputSchema,
      undefined,
      signal,
    ),
  listShopManagementKeys: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysShopManagement.method,
      API_ROUTES.apiKeysShopManagement.path,
      apiKeysShopManagementListOutputSchema,
      undefined,
      signal,
    ),
  createShopManagementKey: (input: ApiKeysShopManagementCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysShopManagementCreate.method,
      API_ROUTES.apiKeysShopManagementCreate.path,
      apiKeysShopManagementCreateOutputSchema,
      input,
      signal,
    ),
  revokeShopManagementKey: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysShopManagementRevoke.method,
      API_ROUTES.apiKeysShopManagementRevoke.path.replace(':id', encodeURIComponent(input.id)),
      apiKeysShopManagementRevokeOutputSchema,
      undefined,
      signal,
    ),
  listShopManagementKeyEvents: (input: ApiKeysShopManagementEventsQuery = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.keyId !== undefined) params.set('keyId', input.keyId);
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const suffix = params.toString();
    const path = API_ROUTES.apiKeysShopManagementEvents.path;
    return request(
      options,
      API_ROUTES.apiKeysShopManagementEvents.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      apiKeysShopManagementEventsOutputSchema,
      undefined,
      signal,
    );
  },
  listApplicationKeys: (signal?: AbortSignal, input: ApiKeysApplicationListQuery = {}) => {
    const params = new URLSearchParams();
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    if (input.cursor !== undefined) params.set('cursor', input.cursor);
    const suffix = params.toString();
    const path = API_ROUTES.apiKeysApplication.path;
    return request(
      options,
      API_ROUTES.apiKeysApplication.method,
      suffix.length > 0 ? `${path}?${suffix}` : path,
      apiKeysApplicationListOutputSchema,
      undefined,
      signal,
    );
  },
  createApplicationKey: (input: ApiKeysApplicationCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysApplicationCreate.method,
      API_ROUTES.apiKeysApplicationCreate.path,
      apiKeysApplicationCreateOutputSchema,
      input,
      signal,
    ),
  revokeApplicationKey: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysApplicationRevoke.method,
      API_ROUTES.apiKeysApplicationRevoke.path.replace(':id', encodeURIComponent(input.id)),
      apiKeysApplicationRevokeOutputSchema,
      undefined,
      signal,
    ),
  purgeShopManagementKeys: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.apiKeysShopManagementPurge.method,
      API_ROUTES.apiKeysShopManagementPurge.path,
      apiKeysShopManagementPurgeOutputSchema,
      undefined,
      signal,
    ),
  listChangeProposals: (input: ChangeProposalListQueryInput = {}, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposals.method,
      withQuery(API_ROUTES.changeProposals.path, input),
      changeProposalsListOutputSchema,
      undefined,
      signal,
    ),
  getChangeProposalSummary: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalSummary.method,
      API_ROUTES.changeProposalSummary.path,
      changeProposalSummaryOutputSchema,
      undefined,
      signal,
    ),
  getChangeProposal: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposal.method,
      API_ROUTES.changeProposal.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalShowOutputSchema,
      undefined,
      signal,
    ),
  rejectChangeProposal: (input: { id: string } & ChangeProposalRejectInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalReject.method,
      API_ROUTES.changeProposalReject.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalRejectOutputSchema,
      input.note === undefined ? {} : { note: input.note },
      signal,
    ),
  approveChangeProposal: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalApprove.method,
      API_ROUTES.changeProposalApprove.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalApproveOutputSchema,
      {},
      signal,
    ),
  getChangeProposalFileLink: (input: { id: string; fileId: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalFile.method,
      API_ROUTES.changeProposalFile.path.replace(':id', encodeURIComponent(input.id)).replace(':fileId', encodeURIComponent(input.fileId)),
      changeProposalFileOutputSchema,
      undefined,
      signal,
    ),
  getChangeProposalGroup: (input: { id: string }, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalGroup.method,
      API_ROUTES.changeProposalGroup.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalGroupOutputSchema,
      undefined,
      signal,
    ),
  approveChangeProposalGroup: (input: { id: string } & ChangeProposalGroupApproveInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalGroupApprove.method,
      API_ROUTES.changeProposalGroupApprove.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalGroupOutputSchema,
      { itemIds: input.itemIds },
      signal,
    ),
  rejectChangeProposalGroup: (input: { id: string } & ChangeProposalRejectInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.changeProposalGroupReject.method,
      API_ROUTES.changeProposalGroupReject.path.replace(':id', encodeURIComponent(input.id)),
      changeProposalGroupOutputSchema,
      input.note === undefined ? {} : { note: input.note },
      signal,
    ),
  listTenantSecrets: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSecrets.method,
      API_ROUTES.tenantSecrets.path,
      tenantSecretsListOutputSchema,
      undefined,
      signal,
    ),
  setTenantSecret: (input: TenantSecretSetInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSecretSet.method,
      API_ROUTES.tenantSecretSet.path,
      tenantSecretSetOutputSchema,
      input,
      signal,
    ),
  deleteTenantSecret: (input: TenantSecretDeleteInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSecretDelete.method,
      API_ROUTES.tenantSecretDelete.path.replace(':key', encodeURIComponent(input.key)),
      tenantSecretDeleteOutputSchema,
      undefined,
      signal,
    ),
  testIntegration: (input: IntegrationTestInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.integrationTest.method,
      API_ROUTES.integrationTest.path,
      integrationTestOutputSchema,
      input,
      signal,
    ),
  telemetryStore: (signal?: AbortSignal) => request(options, API_ROUTES.telemetryStore.method, API_ROUTES.telemetryStore.path, telemetryStoreOutputSchema, undefined, signal),
  connectTelemetry: (input: { connectionString: string; region: string }, signal?: AbortSignal) => request(options, API_ROUTES.telemetryConnect.method, API_ROUTES.telemetryConnect.path, telemetryStoreOutputSchema, input, signal),
  probeTelemetry: (signal?: AbortSignal) => request(options, API_ROUTES.telemetryProbe.method, API_ROUTES.telemetryProbe.path, telemetryStoreOutputSchema, {}, signal),
  disconnectTelemetry: (signal?: AbortSignal) => request(options, API_ROUTES.telemetryDisconnect.method, API_ROUTES.telemetryDisconnect.path, telemetryStoreOutputSchema, {}, signal),
  probeStorage: (input: StorageProbeInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.storageProbe.method,
      API_ROUTES.storageProbe.path,
      storageProbeOutputSchema,
      input,
      signal,
    ),
  configureStorage: (input: StorageConfigureInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.storageConfigure.method,
      API_ROUTES.storageConfigure.path,
      storageConfigureOutputSchema,
      input,
      signal,
    ),
  probeStripePermissions: (input: StripeProbePermissionsInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.stripeProbePermissions.method, API_ROUTES.stripeProbePermissions.path, stripeProbePermissionsOutputSchema, input, signal),
  configureStripe: (input: StripeConfigureInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.stripeConfigure.method,
      API_ROUTES.stripeConfigure.path,
      stripeConfigureOutputSchema,
      input,
      signal,
    ),
  testIfirmaConnection: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.ifirmaTestConnection.method,
      API_ROUTES.ifirmaTestConnection.path,
      ifirmaTestConnectionOutputSchema,
      {},
      signal,
    ),
  testKsefConnection: (mode: 'live' | 'test' = 'live', signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.ksefTestConnection.method,
      API_ROUTES.ksefTestConnection.path,
      ksefTestConnectionOutputSchema,
      { mode },
      signal,
    ),
  listBunnyVideos: (input: { search?: string; page?: number } = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.search !== undefined && input.search !== '') params.set('search', input.search);
    if (input.page !== undefined) params.set('page', String(input.page));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.bunnyVideos.method,
      suffix.length > 0 ? `${API_ROUTES.bunnyVideos.path}?${suffix}` : API_ROUTES.bunnyVideos.path,
      bunnyVideosOutputSchema,
      undefined,
      signal,
    );
  },
  testBunnyConnection: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.bunnyTestConnection.method,
      API_ROUTES.bunnyTestConnection.path,
      bunnyTestConnectionOutputSchema,
      {},
      signal,
    ),
  adoptStripeSubscription: (input: AdoptStripeSubscriptionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.adoptStripeSubscription.method, API_ROUTES.adoptStripeSubscription.path, adoptStripeSubscriptionOutputSchema, input, signal),
  m2mAdoptStripeSubscription: (input: AdoptStripeSubscriptionInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.m2mAdoptStripeSubscription.method, API_ROUTES.m2mAdoptStripeSubscription.path, adoptStripeSubscriptionOutputSchema, input, signal),
  listStripeSubscriptions: (input: ListStripeSubscriptionsInput = {}, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (input.status !== undefined) query.set('status', input.status);
    if (input.unadopted !== undefined) query.set('unadopted', String(input.unadopted));
    if (input.startingAfter !== undefined) query.set('startingAfter', input.startingAfter);
    return request(options, API_ROUTES.listStripeSubscriptions.method, `${API_ROUTES.listStripeSubscriptions.path}?${query}`, listStripeSubscriptionsOutputSchema, undefined, signal);
  },
  m2mListStripeSubscriptions: (input: ListStripeSubscriptionsInput = {}, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (input.status !== undefined) query.set('status', input.status);
    if (input.unadopted !== undefined) query.set('unadopted', String(input.unadopted));
    if (input.startingAfter !== undefined) query.set('startingAfter', input.startingAfter);
    return request(options, API_ROUTES.m2mListStripeSubscriptions.method, `${API_ROUTES.m2mListStripeSubscriptions.path}?${query}`, listStripeSubscriptionsOutputSchema, undefined, signal);
  },
  m2mEnroll: (input: M2mEnrollRequest, signal?: AbortSignal) =>
    request(options, API_ROUTES.m2mEnroll.method, API_ROUTES.m2mEnroll.path, m2mEnrollOutputSchema, input, signal),
  sendM2mTransactionalMessage: (input: M2mTransactionalMessageRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mTransactionalMessagesCreate.method,
      API_ROUTES.m2mTransactionalMessagesCreate.path,
      m2mTransactionalMessageOutputSchema,
      input,
      signal,
    ),
  getM2mTransactionalMessage: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mTransactionalMessage.method,
      API_ROUTES.m2mTransactionalMessage.path.replace(':id', encodeURIComponent(id)),
      m2mTransactionalMessageStatusOutputSchema,
      undefined,
      signal,
    ),
  validateM2mImport: (input: ImportValidateRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportValidate.method,
      API_ROUTES.m2mImportValidate.path,
      m2mImportValidationOutputSchema,
      input,
      signal,
    ),
  importM2mCourses: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportCourses.method,
      API_ROUTES.m2mImportCourses.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mModules: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportModules.method,
      API_ROUTES.m2mImportModules.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mLessons: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportLessons.method,
      API_ROUTES.m2mImportLessons.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mProducts: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportProducts.method,
      API_ROUTES.m2mImportProducts.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mMembers: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportMembers.method,
      API_ROUTES.m2mImportMembers.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mGrants: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportGrants.method,
      API_ROUTES.m2mImportGrants.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  importM2mProgress: (input: ImportWriteRequest, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.m2mImportProgress.method,
      API_ROUTES.m2mImportProgress.path,
      m2mImportBatchOutputSchema,
      input,
      signal,
    ),
  getMemberSettings: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.memberSettings.method,
      API_ROUTES.memberSettings.path,
      memberSettingsOutputSchema,
      undefined,
      signal,
    ),
  getTenantSettings: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSettings.method,
      API_ROUTES.tenantSettings.path,
      tenantSettingsOutputSchema,
      undefined,
      signal,
    ),
  getTenantRouting: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantRouting.method,
      API_ROUTES.tenantRouting.path,
      tenantRoutingOutputSchema,
      undefined,
      signal,
    ),
  listTenantTeam: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantTeam.method, API_ROUTES.tenantTeam.path, tenantTeamOutputSchema, undefined, signal),
  addTenantAdmin: (input: AddTenantAdminInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantTeamAdd.method, API_ROUTES.tenantTeamAdd.path, tenantTeamInvitationOutputSchema, input, signal),
  removeTenantAdmin: (input: RemoveTenantAdminInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tenantTeamRemove.method, API_ROUTES.tenantTeamRemove.path, tenantTeamMutationOutputSchema, input, signal),
  getTenantRedirects: (input: TenantRedirectsQueryInput = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (input.search !== undefined) params.set('search', input.search);
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    if (input.offset !== undefined) params.set('offset', String(input.offset));
    const suffix = params.toString();
    return request(
      options,
      API_ROUTES.tenantRedirects.method,
      suffix.length > 0 ? `${API_ROUTES.tenantRedirects.path}?${suffix}` : API_ROUTES.tenantRedirects.path,
      tenantRedirectsOutputSchema,
      undefined,
      signal,
    );
  },
  createTenantRedirect: (input: TenantRedirectCreateBody, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantRedirectCreate.method,
      API_ROUTES.tenantRedirectCreate.path,
      tenantRedirectOutputSchema,
      input,
      signal,
    ),
  updateTenantRedirect: (input: TenantRedirectUpdateBody, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantRedirectUpdate.method,
      API_ROUTES.tenantRedirectUpdate.path,
      tenantRedirectOutputSchema,
      input,
      signal,
    ),
  deleteTenantRedirect: (input: TenantRedirectDeleteBody, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantRedirectDelete.method,
      API_ROUTES.tenantRedirectDelete.path,
      tenantRedirectDeleteOutputSchema,
      input,
      signal,
    ),
  addTenantDomain: (input: TenantDomainInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantDomainAdd.method,
      API_ROUTES.tenantDomainAdd.path,
      tenantRoutingOutputSchema,
      input,
      signal,
    ),
  checkTenantDomain: (input: TenantDomainInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantDomainCheck.method,
      API_ROUTES.tenantDomainCheck.path,
      tenantRoutingOutputSchema,
      input,
      signal,
    ),
  checkTenantDomainStorageCors: (input: TenantDomainInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantDomainStorageCorsCheck.method,
      API_ROUTES.tenantDomainStorageCorsCheck.path,
      tenantRoutingOutputSchema,
      input,
      signal,
    ),
  removeTenantDomain: (input: TenantDomainInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantDomainRemove.method,
      API_ROUTES.tenantDomainRemove.path,
      tenantDomainRemovalOutputSchema,
      input,
      signal,
    ),
  getSurfaceAssignments: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.surfaceAssignments.method,
      API_ROUTES.surfaceAssignments.path,
      surfaceAssignmentsOutputSchema,
      undefined,
      signal,
    ),
  setSurfaceAssignment: (input: SurfaceAssignmentSetInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.surfaceAssignmentSet.method,
      API_ROUTES.surfaceAssignmentSet.path,
      surfaceAssignmentsOutputSchema,
      input,
      signal,
    ),
  clearSurfaceAssignment: (input: SurfaceAssignmentClearInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.surfaceAssignmentClear.method,
      API_ROUTES.surfaceAssignmentClear.path,
      surfaceAssignmentsOutputSchema,
      input,
      signal,
    ),
  updateTenantSettings: (input: TenantSettingsUpdateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantSettingsUpdate.method,
      API_ROUTES.tenantSettingsUpdate.path,
      tenantSettingsOutputSchema,
      input,
      signal,
    ),
  sendSupportMessage: (input: SupportMessageInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.supportMessage.method,
      API_ROUTES.supportMessage.path,
      supportMessageOutputSchema,
      input,
      signal,
    ),
  resetPlatformData: (input: PlatformDataResetInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.platformDataReset.method,
      API_ROUTES.platformDataReset.path,
      platformDataResetOutputSchema,
      input,
      signal,
    ),
  getOnboarding: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.onboarding.method,
      API_ROUTES.onboarding.path,
      onboardingOutputSchema,
      undefined,
      signal,
    ),
  dismissOnboarding: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.onboardingDismiss.method,
      API_ROUTES.onboardingDismiss.path,
      onboardingOutputSchema,
      {},
      signal,
    ),
  getTenantSetupReadiness: (signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.onboardingSetup.method,
      API_ROUTES.onboardingSetup.path,
      tenantSetupReadinessOutputSchema,
      undefined,
      signal,
    ),
});

export type ApiClient = ReturnType<typeof createApiClient>;

export interface ShopManagementClientOptions {
  baseUrl: string;
  apiKey: string;
  tenant?: string;
  fetchImpl?: typeof fetch;
  traceparent?: () => string | undefined;
}

type ShopCatalogInput<K extends keyof typeof shopCatalogContracts> =
  (typeof shopCatalogContracts)[K] extends { input: infer S extends z.ZodTypeAny } ? z.input<S> : never;

type ShopOrderInput<K extends keyof typeof shopOrderContracts> = z.input<(typeof shopOrderContracts)[K]['input']>;

const withQuery = (path: string, query: Record<string, string | number | undefined>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const suffix = params.toString();
  return suffix.length > 0 ? `${path}?${suffix}` : path;
};

export const createShopManagementClient = (shopOptions: ShopManagementClientOptions) => {
  const options: ApiClientOptions = {
    baseUrl: shopOptions.baseUrl,
    ...(shopOptions.fetchImpl === undefined ? {} : { fetchImpl: shopOptions.fetchImpl }),
    ...(shopOptions.traceparent === undefined ? {} : { traceparent: shopOptions.traceparent }),
    refuseRedirects: { label: 'Shop management' },
    headers: () => ({
      [API_KEY_HEADER]: shopOptions.apiKey,
      ...(shopOptions.tenant === undefined ? {} : { [TENANT_HEADER]: shopOptions.tenant }),
    }),
  };
  const routes = SHOP_CATALOG_ROUTES;
  const contracts = shopCatalogContracts;
  const productPath = (path: string, productId: string): string => path.replace(':productId', encodeURIComponent(productId));
  return {
    listProducts: (signal?: AbortSignal) =>
      request(options, routes.listProducts.method, routes.listProducts.path, contracts.listProducts.output, undefined, signal),
    createProduct: (input: ShopCatalogInput<'createProduct'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.createProduct.method, routes.createProduct.path, proposable.createProduct, input, signal, proposalHeaders(proposal)),
    updateProduct: (input: ShopCatalogInput<'updateProduct'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.updateProduct.method, routes.updateProduct.path, proposable.updateProduct, input, signal, proposalHeaders(proposal)),
    publishProduct: (input: ShopCatalogInput<'publishProduct'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.publishProduct.method, routes.publishProduct.path, proposable.publishProduct, input, signal, proposalHeaders(proposal)),
    unpublishProduct: (input: ShopCatalogInput<'unpublishProduct'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.unpublishProduct.method, routes.unpublishProduct.path, proposable.unpublishProduct, input, signal, proposalHeaders(proposal)),
    deleteProductDraft: (input: ShopCatalogInput<'deleteProductDraft'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.deleteProductDraft.method, routes.deleteProductDraft.path, proposable.deleteProductDraft, input, signal, proposalHeaders(proposal)),
    setProductAccess: (input: ShopCatalogInput<'setProductAccess'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.setProductAccess.method, routes.setProductAccess.path, proposable.setProductAccess, input, signal, proposalHeaders(proposal)),
    listProductPrices: (productId: string, signal?: AbortSignal) =>
      request(options, routes.listProductPrices.method, productPath(routes.listProductPrices.path, productId), contracts.listProductPrices.output, undefined, signal),
    createProductPrice: (input: ShopCatalogInput<'createProductPrice'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.createProductPrice.method, routes.createProductPrice.path, proposable.createProductPrice, input, signal, proposalHeaders(proposal)),
    deactivateProductPrice: (input: ShopCatalogInput<'deactivateProductPrice'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.deactivateProductPrice.method, routes.deactivateProductPrice.path, proposable.deactivateProductPrice, input, signal, proposalHeaders(proposal)),
    getProductStock: (productId: string, signal?: AbortSignal) =>
      request(options, routes.getProductStock.method, productPath(routes.getProductStock.path, productId), contracts.getProductStock.output, undefined, signal),
    enableProductStock: (input: ShopCatalogInput<'enableProductStock'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.enableProductStock.method, routes.enableProductStock.path, proposable.enableProductStock, input, signal, proposalHeaders(proposal)),
    adjustProductStock: (input: ShopCatalogInput<'adjustProductStock'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.adjustProductStock.method, routes.adjustProductStock.path, proposable.adjustProductStock, input, signal, proposalHeaders(proposal)),
    setProductStockThreshold: (input: ShopCatalogInput<'setProductStockThreshold'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.setProductStockThreshold.method, routes.setProductStockThreshold.path, proposable.setProductStockThreshold, input, signal, proposalHeaders(proposal)),
    startPurchaseSmokeCheckout: (input: PurchaseSmokeStart, signal?: AbortSignal) =>
      request(options, PURCHASE_SMOKE_ROUTES.start.method, PURCHASE_SMOKE_ROUTES.start.path, purchaseSmokeContracts.start.output, input, signal),
    getPurchaseSmokeResult: (reference: string, signal?: AbortSignal) =>
      request(options, PURCHASE_SMOKE_ROUTES.result.method, PURCHASE_SMOKE_ROUTES.result.path.replace(':reference', encodeURIComponent(reference)), purchaseSmokeContracts.result.output, undefined, signal),
    ...shopOrderMethods(options),
    ...shopSettingsMethods(options),
    ...shopAssetsMethods(options),
    ...shopDownloadMethods(options),
    ...shopIntegrationMethods(options),
    ...shopProposalMethods(options),
    ...shopCourseMethods(options),
    ...shopCouponMethods(options),
  };
};

export interface ApplicationClientOptions {
  baseUrl: string;
  apiKey: string;
  tenant?: string;
  fetchImpl?: typeof fetch;
}

export const createApplicationClient = (applicationOptions: ApplicationClientOptions) => {
  const options: ApiClientOptions = {
    baseUrl: applicationOptions.baseUrl,
    ...(applicationOptions.fetchImpl === undefined ? {} : { fetchImpl: applicationOptions.fetchImpl }),
    refuseRedirects: { label: 'Entitlement check' },
    headers: () => ({
      [API_KEY_HEADER]: applicationOptions.apiKey,
      ...(applicationOptions.tenant === undefined ? {} : { [TENANT_HEADER]: applicationOptions.tenant }),
    }),
  };
  return {
    checkEntitlements: (input: EntitlementCheckInput, signal?: AbortSignal) =>
      request(
        options,
        API_ROUTES.m2mEntitlementCheck.method,
        API_ROUTES.m2mEntitlementCheck.path,
        entitlementContracts.checkEntitlements.output,
        input,
        signal,
      ),
  };
};

export type ApplicationClient = ReturnType<typeof createApplicationClient>;

export const isProposedChange = (value: { outcome: string }): value is ChangeProposalProposedOutput =>
  value.outcome === 'proposed';

export interface ProposalRequestOptions {
  groupId?: string;
}

const proposalHeaders = (proposal: ProposalRequestOptions | undefined): { headers: Record<string, string> } | undefined =>
  proposal?.groupId === undefined ? undefined : { headers: { [PROPOSAL_GROUP_HEADER]: proposal.groupId } };

const proposable = {
  createProduct: proposableOutputSchema(shopCatalogContracts.createProduct.output),
  updateProduct: proposableOutputSchema(shopCatalogContracts.updateProduct.output),
  publishProduct: proposableOutputSchema(shopCatalogContracts.publishProduct.output),
  unpublishProduct: proposableOutputSchema(shopCatalogContracts.unpublishProduct.output),
  deleteProductDraft: proposableOutputSchema(shopCatalogContracts.deleteProductDraft.output),
  setProductAccess: proposableOutputSchema(shopCatalogContracts.setProductAccess.output),
  createProductPrice: proposableOutputSchema(shopCatalogContracts.createProductPrice.output),
  deactivateProductPrice: proposableOutputSchema(shopCatalogContracts.deactivateProductPrice.output),
  enableProductStock: proposableOutputSchema(shopCatalogContracts.enableProductStock.output),
  adjustProductStock: proposableOutputSchema(shopCatalogContracts.adjustProductStock.output),
  setProductStockThreshold: proposableOutputSchema(shopCatalogContracts.setProductStockThreshold.output),
  updateSettings: proposableOutputSchema(shopSettingsContracts.updateSettings.output),
  createSalesLink: proposableOutputSchema(shopAssetsContracts.createSalesLink.output),
  updateSalesLink: proposableOutputSchema(shopAssetsContracts.updateSalesLink.output),
  deleteSalesLink: proposableOutputSchema(shopAssetsContracts.deleteSalesLink.output),
  addProductDownload: proposableOutputSchema(shopDownloadContracts.addProductDownload.output),
  replaceProductDownload: proposableOutputSchema(shopDownloadContracts.replaceProductDownload.output),
  removeProductDownload: proposableOutputSchema(shopDownloadContracts.removeProductDownload.output),
  setShipxSender: proposableOutputSchema(shopIntegrationContracts.shipxSetSender.output),
};

const shopProposalMethods = (options: ApiClientOptions) => {
  const routes = SHOP_PROPOSAL_ROUTES;
  const contracts = shopProposalContracts;
  const proposalPath = (path: string, id: string): string => path.replace(':id', encodeURIComponent(id));
  return {
    listProposals: (input: ChangeProposalListQueryInput = {}, signal?: AbortSignal) =>
      request(options, routes.listProposals.method, withQuery(routes.listProposals.path, input), contracts.listProposals.output, undefined, signal),
    getProposal: (id: string, signal?: AbortSignal) =>
      request(options, routes.getProposal.method, proposalPath(routes.getProposal.path, id), contracts.getProposal.output, undefined, signal),
    withdrawProposal: (id: string, signal?: AbortSignal) =>
      request(options, routes.withdrawProposal.method, proposalPath(routes.withdrawProposal.path, id), contracts.withdrawProposal.output, {}, signal),
    createProposalGroup: (input: ChangeProposalGroupCreateInput, signal?: AbortSignal) =>
      request(options, routes.createGroup.method, routes.createGroup.path, contracts.createGroup.output, input, signal),
    getProposalGroup: (id: string, signal?: AbortSignal) =>
      request(options, routes.getGroup.method, proposalPath(routes.getGroup.path, id), contracts.getGroup.output, undefined, signal),
    withdrawProposalGroup: (id: string, signal?: AbortSignal) =>
      request(options, routes.withdrawGroup.method, proposalPath(routes.withdrawGroup.path, id), contracts.withdrawGroup.output, {}, signal),
  };
};

const shopOrderMethods = (options: ApiClientOptions) => {
  const routes = SHOP_ORDER_ROUTES;
  const contracts = shopOrderContracts;
  const orderPath = (path: string, orderId: string): string => path.replace(':orderId', encodeURIComponent(orderId));
  return {
    ...furgonetkaOrderMethods(options, routes),
    listOrders: (input: ShopOrderInput<'listOrders'> = {}, signal?: AbortSignal) =>
      request(options, routes.listOrders.method, withQuery(routes.listOrders.path, input), contracts.listOrders.output, undefined, signal),
    exportOrders: (input: ShopOrderInput<'exportOrders'>, signal?: AbortSignal) =>
      request(options, routes.exportOrders.method, withQuery(routes.exportOrders.path, input), contracts.exportOrders.output, undefined, signal),
    ordersPackingList: (input: ShopOrderInput<'ordersPackingList'>, signal?: AbortSignal) =>
      request(options, routes.ordersPackingList.method, withQuery(routes.ordersPackingList.path, input), contracts.ordersPackingList.output, undefined, signal),
    verifyOrder: (input: ShopOrderInput<'verifyOrder'>, signal?: AbortSignal) =>
      request(options, routes.verifyOrder.method, routes.verifyOrder.path.replace(':reference', encodeURIComponent(input.reference)), contracts.verifyOrder.output, undefined, signal),
    getOrder: (orderId: string, signal?: AbortSignal) =>
      request(options, routes.getOrder.method, orderPath(routes.getOrder.path, orderId), contracts.getOrder.output, undefined, signal),
    shipOrder: (input: ShopOrderInput<'shipOrder'>, signal?: AbortSignal) =>
      request(options, routes.shipOrder.method, orderPath(routes.shipOrder.path, input.orderId), contracts.shipOrder.output, input, signal),
    issueOrderLine: (input: ShopOrderInput<'issueOrderLine'>, signal?: AbortSignal) =>
      request(options, routes.issueOrderLine.method, orderPath(routes.issueOrderLine.path, input.orderId).replace(':productId', encodeURIComponent(input.productId)), contracts.issueOrderLine.output, input, signal),
    shipxShipment: (input: ShopOrderInput<'shipxShipment'>, signal?: AbortSignal) =>
      request(options, routes.shipxShipment.method, orderPath(routes.shipxShipment.path, input.orderId), contracts.shipxShipment.output, undefined, signal),
    shipxCreate: (input: ShopOrderInput<'shipxCreate'>, signal?: AbortSignal) =>
      request(options, routes.shipxCreate.method, orderPath(routes.shipxCreate.path, input.orderId), contracts.shipxCreate.output, { ...(input.parcelTemplate === undefined ? {} : { parcelTemplate: input.parcelTemplate }), ...(input.sendingMethod === undefined ? {} : { sendingMethod: input.sendingMethod }), ...(input.markShipped === undefined ? {} : { markShipped: input.markShipped }) }, signal),
    shipxRefresh: (input: ShopOrderInput<'shipxRefresh'>, signal?: AbortSignal) =>
      request(options, routes.shipxRefresh.method, orderPath(routes.shipxRefresh.path, input.orderId), contracts.shipxRefresh.output, {}, signal),
    shipxDiscard: (input: ShopOrderInput<'shipxDiscard'>, signal?: AbortSignal) =>
      request(options, routes.shipxDiscard.method, orderPath(routes.shipxDiscard.path, input.orderId), contracts.shipxDiscard.output, {}, signal),
    shipxLabel: (input: ShopOrderInput<'shipxLabel'>, signal?: AbortSignal) =>
      request(options, routes.shipxLabel.method, orderPath(routes.shipxLabel.path, input.orderId), contracts.shipxLabel.output, {}, signal, { headers: {}, responseBinary: 'application/pdf' }),
  };
};

const shopSettingsMethods = (options: ApiClientOptions) => {
  const routes = SHOP_SETTINGS_ROUTES;
  const contracts = shopSettingsContracts;
  return {
    getSettings: (signal?: AbortSignal) =>
      request(options, routes.getSettings.method, routes.getSettings.path, contracts.getSettings.output, undefined, signal),
    updateSettings: (input: ShopSettingsPatch, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.updateSettings.method, routes.updateSettings.path, proposable.updateSettings, input, signal, proposalHeaders(proposal)),
    uploadBrandingAsset: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
      uploadImageAsset(options, routes.brandingAssetUpload, routes.brandingAssetComplete, SHOP_IMAGE_ASSET_SCHEMAS, input, signal),
  };
};

type ShopAssetsInput<K extends keyof typeof shopAssetsContracts> = z.input<(typeof shopAssetsContracts)[K]['input']>;

const shopAssetsMethods = (options: ApiClientOptions) => {
  const routes = SHOP_ASSETS_ROUTES;
  const contracts = shopAssetsContracts;
  const linkPath = (path: string, id: string): string => path.replace(':id', encodeURIComponent(id));
  return {
    uploadProductCover: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
      uploadImageAsset(options, routes.productCoverUpload, routes.productCoverComplete, SHOP_IMAGE_ASSET_SCHEMAS, input, signal),
    uploadProductImage: (input: ImageAssetFileUpload, signal?: AbortSignal) =>
      uploadImageAsset(
        options,
        routes.productImageUpload,
        routes.productImageComplete,
        { begin: contracts.productImageUpload.output, complete: contracts.productImageComplete.output },
        input,
        signal,
      ),
    listSalesLinks: (signal?: AbortSignal) =>
      request(options, routes.listSalesLinks.method, routes.listSalesLinks.path, contracts.listSalesLinks.output, undefined, signal),
    getSalesLink: (input: ShopAssetsInput<'getSalesLink'>, signal?: AbortSignal) =>
      request(options, routes.getSalesLink.method, linkPath(routes.getSalesLink.path, input.id), contracts.getSalesLink.output, undefined, signal),
    createSalesLink: (input: ShopAssetsInput<'createSalesLink'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.createSalesLink.method, routes.createSalesLink.path, proposable.createSalesLink, input, signal, proposalHeaders(proposal)),
    updateSalesLink: (input: ShopAssetsInput<'updateSalesLink'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.updateSalesLink.method, linkPath(routes.updateSalesLink.path, input.id), proposable.updateSalesLink, input, signal, proposalHeaders(proposal)),
    deleteSalesLink: (input: ShopAssetsInput<'deleteSalesLink'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.deleteSalesLink.method, linkPath(routes.deleteSalesLink.path, input.id), proposable.deleteSalesLink, undefined, signal, proposalHeaders(proposal)),
  };
};

type ShopDownloadInput<K extends 'copyStagedDownload' | 'addProductDownload' | 'replaceProductDownload' | 'removeProductDownload'> =
  z.input<(typeof shopDownloadContracts)[K]['input']>;

const shopDownloadMethods = (options: ApiClientOptions) => {
  const routes = SHOP_DOWNLOAD_ROUTES;
  const contracts = shopDownloadContracts;
  return {
    listProductDownloads: (productId: string, signal?: AbortSignal) =>
      request(options, routes.listProductDownloads.method, routes.listProductDownloads.path.replace(':productId', encodeURIComponent(productId)), contracts.listProductDownloads.output, undefined, signal),
    stageProductDownload: (input: StagedDownloadFileUpload, signal?: AbortSignal) =>
      uploadPresignedStorageAsset(
        input,
        options.fetchImpl ?? fetch,
        () => request(options, routes.uploadStagedDownload.method, routes.uploadStagedDownload.path, contracts.uploadStagedDownload.output, {
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
        }, signal),
        (started) => started.upload,
        (started) => request(options, routes.completeStagedDownload.method, routes.completeStagedDownload.path, contracts.completeStagedDownload.output, { uploadId: started.upload.id }, signal),
        signal,
      ),
    copyProductDownload: (input: ShopDownloadInput<'copyStagedDownload'>, signal?: AbortSignal) =>
      request(options, routes.copyStagedDownload.method, routes.copyStagedDownload.path, contracts.copyStagedDownload.output, input, signal),
    listStagedDownloads: (signal?: AbortSignal) =>
      request(options, routes.listStagedDownloads.method, routes.listStagedDownloads.path, contracts.listStagedDownloads.output, undefined, signal),
    discardStagedDownload: (id: string, signal?: AbortSignal) =>
      request(options, routes.discardStagedDownload.method, routes.discardStagedDownload.path.replace(':id', encodeURIComponent(id)), contracts.discardStagedDownload.output, undefined, signal),
    addProductDownload: (input: ShopDownloadInput<'addProductDownload'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.addProductDownload.method, routes.addProductDownload.path, proposable.addProductDownload, input, signal, proposalHeaders(proposal)),
    replaceProductDownload: (input: ShopDownloadInput<'replaceProductDownload'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.replaceProductDownload.method, routes.replaceProductDownload.path, proposable.replaceProductDownload, input, signal, proposalHeaders(proposal)),
    removeProductDownload: (input: ShopDownloadInput<'removeProductDownload'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.removeProductDownload.method, routes.removeProductDownload.path, proposable.removeProductDownload, input, signal, proposalHeaders(proposal)),
  };
};

type FurgonetkaSlotInput = z.input<typeof furgonetkaContracts.services.input>;
type FurgonetkaConfigureInput = z.input<typeof furgonetkaContracts.configure.input>;
const serviceQuery = (path: string, input: FurgonetkaSlotInput) => `${path}?${new URLSearchParams(input)}`;

const shopCourseMethods = (options: ApiClientOptions) => {
  const routes = SHOP_COURSE_ROUTES;
  const contracts = shopCourseContracts;
  const idPath = (path: string, id: string): string => path.replace(':id', encodeURIComponent(id));
  const pathIdSchema = shopCourseCatalogIdSchema.refine((id) => id !== '.' && id !== '..', 'An id in a request path is not . or ..');
  const courseIdRequest = async (
    route: { method: 'POST'; path: string },
    id: string,
    signal?: AbortSignal,
    proposal?: ProposalRequestOptions,
  ): Promise<WriteResult<ChangeProposalProposedOutput>> => {
    const courseId = pathIdSchema.safeParse(id);
    if (!courseId.success) return err(validation('Invalid course id', courseId.error.flatten()));
    return request(options, route.method, idPath(route.path, courseId.data), contracts.archiveCourse.output, {}, signal, proposalHeaders(proposal));
  };
  const renameRequest = async (
    route: { method: 'POST'; path: string },
    kind: 'lesson' | 'module',
    id: string,
    input: unknown,
    signal?: AbortSignal,
    proposal?: ProposalRequestOptions,
  ): Promise<WriteResult<ChangeProposalProposedOutput>> => {
    const parsedId = pathIdSchema.safeParse(id);
    if (!parsedId.success) return err(validation(`Invalid ${kind} id`, parsedId.error.flatten()));
    return request(options, route.method, idPath(route.path, parsedId.data), contracts.renameLesson.output, input, signal, proposalHeaders(proposal));
  };
  return {
    listCourses: (input: ShopCourseCatalogListQuery = {}, signal?: AbortSignal) =>
      request(options, routes.listCourses.method, withQuery(routes.listCourses.path, input), contracts.listCourses.output, undefined, signal),
    getCourse: (id: string, signal?: AbortSignal) =>
      request(options, routes.getCourse.method, idPath(routes.getCourse.path, id), contracts.getCourse.output, undefined, signal),
    listModules: (input: ShopCourseCatalogListQuery = {}, signal?: AbortSignal) =>
      request(options, routes.listModules.method, withQuery(routes.listModules.path, input), contracts.listModules.output, undefined, signal),
    listLessons: (input: ShopCourseCatalogListQuery = {}, signal?: AbortSignal) =>
      request(options, routes.listLessons.method, withQuery(routes.listLessons.path, input), contracts.listLessons.output, undefined, signal),
    getLesson: (id: string, signal?: AbortSignal) =>
      request(options, routes.getLesson.method, idPath(routes.getLesson.path, id), contracts.getLesson.output, undefined, signal),
    proposeCourse: (input: z.input<typeof contracts.createCourse.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.createCourse.method, routes.createCourse.path, contracts.createCourse.output, input, signal, proposalHeaders(proposal)),
    proposeCourseRename: async (
      id: string,
      input: z.input<typeof contracts.renameCourse.input>,
      signal?: AbortSignal,
      proposal?: ProposalRequestOptions,
    ): Promise<WriteResult<ChangeProposalProposedOutput>> => {
      const courseId = pathIdSchema.safeParse(id);
      if (!courseId.success) return err(validation('Invalid course id', courseId.error.flatten()));
      return request(options, routes.renameCourse.method, idPath(routes.renameCourse.path, courseId.data), contracts.renameCourse.output, input, signal, proposalHeaders(proposal));
    },
    proposeCourseUpdate: async (
      id: string,
      input: z.input<typeof contracts.updateCourse.input>,
      signal?: AbortSignal,
      proposal?: ProposalRequestOptions,
    ): Promise<WriteResult<ChangeProposalProposedOutput>> => {
      const courseId = pathIdSchema.safeParse(id);
      if (!courseId.success) return err(validation('Invalid course id', courseId.error.flatten()));
      return request(options, routes.updateCourse.method, idPath(routes.updateCourse.path, courseId.data), contracts.updateCourse.output, input, signal, proposalHeaders(proposal));
    },
    proposeCourseArchive: (id: string, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      courseIdRequest(routes.archiveCourse, id, signal, proposal),
    proposeCourseRestore: (id: string, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      courseIdRequest(routes.restoreCourse, id, signal, proposal),
    proposeLesson: (input: z.input<typeof contracts.createLesson.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.createLesson.method, routes.createLesson.path, contracts.createLesson.output, input, signal, proposalHeaders(proposal)),
    proposeModule: (input: z.input<typeof contracts.createModule.input>, signal: AbortSignal | undefined, proposal: { groupId: string }) =>
      request(options, routes.createModule.method, routes.createModule.path, contracts.createModule.output, input, signal, proposalHeaders(proposal)),
    proposeLessonRename: (id: string, input: z.input<typeof contracts.renameLesson.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      renameRequest(routes.renameLesson, 'lesson', id, input, signal, proposal),
    proposeLessonContent: (id: string, input: z.input<typeof contracts.setLessonContent.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      renameRequest(routes.setLessonContent, 'lesson', id, input, signal, proposal),
    proposeLessonDuration: (id: string, input: z.input<typeof contracts.setLessonDuration.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      renameRequest(routes.setLessonDuration, 'lesson', id, input, signal, proposal),
    proposeLessonPreview: (id: string, input: z.input<typeof contracts.setLessonPreview.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      renameRequest(routes.setLessonPreview, 'lesson', id, input, signal, proposal),
    proposeModuleRename: (id: string, input: z.input<typeof contracts.renameModule.input>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      renameRequest(routes.renameModule, 'module', id, input, signal, proposal),
  };
};

const shopCouponMethods = (options: ApiClientOptions) => {
  const routes = SHOP_COUPON_ROUTES;
  const contracts = shopCouponContracts;
  const pathIdSchema = shopCourseCatalogIdSchema.refine((id) => id !== '.' && id !== '..', 'An id in a request path is not . or ..');
  const couponPath = (path: string, id: string) => {
    const couponId = pathIdSchema.safeParse(id);
    return couponId.success ? ok(path.replace(':id', encodeURIComponent(couponId.data))) : err(validation('Invalid coupon id', couponId.error.flatten()));
  };
  return {
    listCoupons: (input: ShopCouponListQuery = {}, signal?: AbortSignal) =>
      request(options, routes.listCoupons.method, withQuery(routes.listCoupons.path, input), contracts.listCoupons.output, undefined, signal),
    getCoupon: async (id: string, signal?: AbortSignal): Promise<ReadResult<{ coupon: ShopCoupon }>> => {
      const path = couponPath(routes.getCoupon.path, id);
      return path.ok ? request(options, routes.getCoupon.method, path.value, contracts.getCoupon.output, undefined, signal) : path;
    },
    proposeCoupon: (input: z.input<typeof contracts.createCoupon.input>, signal?: AbortSignal) =>
      request(options, routes.createCoupon.method, routes.createCoupon.path, contracts.createCoupon.output, input, signal),
    proposeCouponArchive: async (id: string, signal?: AbortSignal): Promise<WriteResult<ChangeProposalProposedOutput>> => {
      if (isChangeProposalReference(id)) return err(validation('Invalid coupon id: a coupon archive names a live coupon, never a proposal reference'));
      const path = couponPath(routes.archiveCoupon.path, id);
      return path.ok ? request(options, routes.archiveCoupon.method, path.value, contracts.archiveCoupon.output, {}, signal) : path;
    },
  };
};

type ShopIntegrationInput<K extends 'setSecret' | 'deleteSecret' | 'stripeConfigure' | 'stripeProbe' | 'storageConfigure' | 'shipxConfigure' | 'shipxSetSender'> =
  z.input<(typeof shopIntegrationContracts)[K]['input']>;

const shopIntegrationMethods = (options: ApiClientOptions) => {
  const routes = SHOP_INTEGRATION_ROUTES;
  const contracts = shopIntegrationContracts;
  return {
    listIntegrationSecrets: (signal?: AbortSignal) =>
      request(options, routes.listSecrets.method, routes.listSecrets.path, contracts.listSecrets.output, undefined, signal),
    setIntegrationSecret: (input: ShopIntegrationInput<'setSecret'>, signal?: AbortSignal) =>
      request(options, routes.setSecret.method, routes.setSecret.path, contracts.setSecret.output, input, signal),
    deleteIntegrationSecret: (input: ShopIntegrationInput<'deleteSecret'>, signal?: AbortSignal) =>
      request(options, routes.deleteSecret.method, routes.deleteSecret.path.replace(':key', encodeURIComponent(input.key)), contracts.deleteSecret.output, undefined, signal),
    configureStripe: (input: ShopIntegrationInput<'stripeConfigure'>, signal?: AbortSignal) =>
      request(options, routes.stripeConfigure.method, routes.stripeConfigure.path, contracts.stripeConfigure.output, input, signal),
    probeStripe: (input: ShopIntegrationInput<'stripeProbe'>, signal?: AbortSignal) =>
      request(options, routes.stripeProbe.method, routes.stripeProbe.path, contracts.stripeProbe.output, input, signal),
    configureStorage: (input: ShopIntegrationInput<'storageConfigure'>, signal?: AbortSignal) =>
      request(options, routes.storageConfigure.method, routes.storageConfigure.path, contracts.storageConfigure.output, input, signal),
    getFurgonetkaSettings: (signal?: AbortSignal) => request(options, 'GET', routes.furgonetkaSettings.path, furgonetkaContracts.settings.output, undefined, signal),
    configureFurgonetka: (input: FurgonetkaConfigureInput, signal?: AbortSignal) => request(options, 'POST', routes.furgonetkaConfigure.path, furgonetkaContracts.configure.output, input, signal),
    listFurgonetkaServices: (input: FurgonetkaSlotInput, signal?: AbortSignal) => request(options, 'GET', serviceQuery(routes.furgonetkaServices.path, input), furgonetkaContracts.services.output, undefined, signal),

    getShipxSettings: (signal?: AbortSignal) =>
      request(options, routes.shipxSettings.method, routes.shipxSettings.path, contracts.shipxSettings.output, undefined, signal),
    configureShipx: (input: ShopIntegrationInput<'shipxConfigure'>, signal?: AbortSignal) =>
      request(options, routes.shipxConfigure.method, routes.shipxConfigure.path, contracts.shipxConfigure.output, input, signal),
    getShipxSender: (signal?: AbortSignal) =>
      request(options, routes.shipxSender.method, routes.shipxSender.path, contracts.shipxSender.output, undefined, signal),
    setShipxSender: (input: ShopIntegrationInput<'shipxSetSender'>, signal?: AbortSignal, proposal?: ProposalRequestOptions) =>
      request(options, routes.shipxSetSender.method, routes.shipxSetSender.path, proposable.setShipxSender, input, signal, proposalHeaders(proposal)),
  };
};

export type ShopManagementClient = ReturnType<typeof createShopManagementClient>;

/** For TanStack Query: converts a Result into value-or-throw at the query boundary. */
export const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new ApiError(result.error);
  return result.value;
};

export class ApiError extends Error {
  readonly appError: AppError;

  constructor(appError: AppError) {
    super(appError.message);
    this.name = 'ApiError';
    this.appError = appError;
  }
}
