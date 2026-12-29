import type { EmailSendPersonContext, Language, ListLayout, ListLayoutId } from '#core/domain/index.js';
import type { AddTenantAdminInput, RemoveTenantAdminInput } from '#core/domain/index.js';
import type { StripeProbePermissionsInput } from '#core/domain/index.js';
import type { ConsumerSalesQuery } from '#core/domain/index.js';
import { DOWNLOAD_COPY_PAGE_SIZE } from '#core/domain/index.js';
import type { AdoptStripeSubscriptionInput } from '#core/domain/index.js';
import type { SurfaceRole } from '#core/domain/surface-domain.js';
import { skipToken } from '@tanstack/query-core';
import type {
  DefaultError,
  FetchQueryOptions,
  MutationFunction,
  MutationKey,
  MutationOptions,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from '@tanstack/query-core';

import type {
  MarkLessonEditionInput, UnmarkLessonEditionInput,
  AccountSessionRevokeInput,
  AccountEmailChangeConfirmInput,
  AccountEmailChangeRequestInput,
  CourseCreateInput,
  ApiKeyCreateInput,
  ApiKeyImportAuditQuery,
  ApiKeyRevokeInput,
  AuthResolveRequest,
  CheckoutCartSessionRequest,
  CheckoutSessionRequest,
  CheckoutInlineRetireRequest,
  ContentVersionRestoreInput,
  CouponCartCheckoutValidationRequest,
  CouponCheckoutValidationRequest,
  CouponArchiveRequest,
  CouponCreateRequest,
  CouponStatsExportQueryInput,
  CouponStatsQueryInput,
  CourseUpdateInput,
  EventCreateInput,
  EventRefInput,
  EventRsvpInput,
  EventUpdateInput,
  EventsBySpaceInput,
  GrantCreateInput,
  GrantRevokeInput,
  EmailSendsExportQueryInput,
  EmailSendsQueryInput,
  SchedulerRunsQueryInput,
  LastViewedInput,
  LessonCompleteInput,
  LessonUncompleteInput,
  LessonCreateInput,
  LessonUpdateInput,
  MemberUpcomingEventsInput,
  MeProfileUpdateInput,
  MessagesListInput,
  MessagesBlockInput,
  MessagesReadInput,
  MessagesSendInput,
  MessagesStartInput,
  MessagesThreadInput,
  MemberHomeFeedGetInput,
  MemberProgressResetInput,
  ImpersonationStartRequest,
  TenantAuditEventsQueryInput,
  MemberBanInput,
  MemberEmailReassignmentInput,
  MemberCreateInput,
  MemberRemoveInput,
  MemberErasureRequestCreateInput,
  MemberErasureRequestsQueryInput,
  MarketingAudiencePreviewInput,
  MarketingCampaignActionInput,
  MarketingCampaignUncertainInput,
  MarketingCampaignCreateInput,
  MarketingCampaignScheduleInput,
  MarketingCampaignUpdateInput,
  MarketingConsentDefinitionCreateInput,
  MarketingConsentDefinitionUpdateInput,
  MarketingDocumentCreateInput,
  MarketingDocumentPublishInput,
  MarketingDocumentUpdateInput,
  MarketingLayoutSaveInput,
  MarketingSesSettingsUpdateInput,
  MarketingSesIdentityStartInput,
  ModuleAttachInput,
  ModuleDetachInput,
  ModuleCreateInput,
  ModuleUpdateInput,
  NotificationReadInput,
  NotificationsListInput,
  DiscussionGetInput,
  DiscussionThreadGetInput,
  PostCreateInput,
  PostDeleteInput,
  PostPinInput,
  PostReportInput,
  ReportResolveInput,
  DmReportInput,
  DmReportResolveInput,
  DmReportsListInput,
  ReportsListInput,
  PostReactInput,
  PostUpdateInput,
  PostsSearchInput,
  PublicSpaceEventInput,
  PublicSpaceThreadGetInput,
  SpaceArchiveInput,
  SpaceCreateInput,
  SpaceFeedGetInput,
  SpaceFollowInput,
  SpaceSeenInput,
  SpaceUpdateInput,
  SupportMessageInput,
  PlatformDataResetInput,
  ProductsAccessItemsInput,
  ProductsPublishInput,
  ProductsUnpublishInput,
  ProductsUpdateInput,
  ProductPriceCreateInput,
  ProductPriceDeactivateInput,
  ProductStockAdjustInput,
  ProductStockEnableInput,
  ProductStockThresholdInput,
  OrdersListQueryInput,
  OrdersReconciliationQueryInput,
  PaymentEventRejectionsQueryInput,
  OrdersExportQueryInput,
  SimulatePurchaseInput,
  TenantCreateInput,
  TenantSecretDeleteInput,
  IntegrationTestInput,
  StorageConfigureInput,
  StorageProbeInput,
  StripeConfigureInput,
  TenantSecretSetInput,
  TenantDomainInput,
  TenantRedirectsQueryInput,
  TenantRedirectCreateBody,
  TenantRedirectDeleteBody,
  TenantRedirectUpdateBody,
  TenantSettingsUpdateInput,
  ChangeProposalGroupApproveInput,
  ChangeProposalListQueryInput,
  ChangeProposalRejectInput,
} from '#core/contract/index.js';
import type { MemberExportFormat, NewProductInput, OrderExportFormat } from '#core/domain/index.js';

import type { AuthClientPort, AuthSessionResult } from './auth-port.js';
import {
  unwrap,
  type ApiClient,
  type ProductDownloadFileUpload,
  type ImageAssetFileUpload,
  type ReadResult,
  type WriteResult,
} from './http.js';
import type { LessonAttachmentFileUpload } from './http.js';
import { salesLinkScopes } from './sales-links.js';
import { shipxSettingsInvalidates } from './shipx.js';

/**
 * Identity helpers that type descriptors against `@tanstack/query-core` option
 * types (never `@tanstack/react-query`, which `core/client` may not import).
 * They bind the `queryFn` result type to the key so `useQuery`/`useMutation`
 * infer `data`/`variables` at the call site without explicit generics.
 *
 * CQRS partition is enforced here: `defineQuery` accepts only a read-tagged
 * `call` (a GET contract route), `defineMutation` only a write-tagged one.
 * Each helper owns the `unwrap` so the tag never leaks into `data`/`variables`.
 */
export type QueryDescriptor<TQueryFnData, TQueryKey extends QueryKey> = FetchQueryOptions<
  TQueryFnData,
  DefaultError,
  TQueryFnData,
  TQueryKey
> & { queryFn: QueryFunction<TQueryFnData, TQueryKey> };

type ReadCall<TQueryFnData, TQueryKey extends QueryKey> = (
  context: QueryFunctionContext<TQueryKey>,
) => Promise<ReadResult<TQueryFnData>>;

type DefineQueryInput<TQueryFnData, TQueryKey extends QueryKey> = Omit<
  QueryDescriptor<TQueryFnData, TQueryKey>,
  'queryFn'
> & { call: ReadCall<TQueryFnData, TQueryKey> };

const defineQuery = <TQueryFnData, TQueryKey extends QueryKey>(
  input: DefineQueryInput<TQueryFnData, TQueryKey>,
): QueryDescriptor<TQueryFnData, TQueryKey> => {
  const { call, ...rest } = input;
  return { ...rest, queryFn: async (context) => unwrap(await call(context)) };
};

/** Cursor page parameter: `undefined` asks the route for the newest page. */
type CursorPageParam = string | undefined;

export type CursorQueryDescriptor<TPage, TQueryKey extends QueryKey> = {
  queryKey: TQueryKey;
  queryFn: QueryFunction<TPage, TQueryKey, CursorPageParam>;
  initialPageParam: CursorPageParam;
  getNextPageParam: (page: TPage) => CursorPageParam;
};

const defineCursorQuery = <TPage, TQueryKey extends QueryKey>(input: {
  queryKey: TQueryKey;
  call: (context: QueryFunctionContext<TQueryKey, CursorPageParam>) => Promise<ReadResult<TPage>>;
  nextCursor: (page: TPage) => string | null;
}): CursorQueryDescriptor<TPage, TQueryKey> => ({
  queryKey: input.queryKey,
  queryFn: async (context) => unwrap(await input.call(context)),
  initialPageParam: undefined,
  getNextPageParam: (page) => input.nextCursor(page) ?? undefined,
});

export type MutationDescriptor<TData, TVariables> = MutationOptions<
  TData,
  DefaultError,
  TVariables
> & { mutationKey: MutationKey; mutationFn: MutationFunction<TData, TVariables> };

type WriteCall<TData, TVariables> = (variables: TVariables) => Promise<WriteResult<TData>>;

type DefineMutationInput<TData, TVariables> = Omit<
  MutationDescriptor<TData, TVariables>,
  'mutationFn'
> & { call: WriteCall<TData, TVariables> };

const defineMutation = <TData, TVariables>(
  input: DefineMutationInput<TData, TVariables>,
): MutationDescriptor<TData, TVariables> => {
  const { call, ...rest } = input;
  return { ...rest, mutationFn: async (variables) => unwrap(await call(variables)) };
};

/**
 * Query keys are the public API of each resource: general → specific, matched
 * by prefix for invalidation and per-prefix defaults. Never hand-copy a key.
 */
const meScopes = {
  all: () => ['me'] as const,
  profile: () => ['me', 'profile'] as const,
  avatar: (action: 'upload' | 'remove') => ['me', 'avatar', action] as const,
};

const healthScopes = {
  all: () => ['health'] as const,
};

const tenantsScopes = {
  all: () => ['tenants'] as const,
};

const publicOfferScopes = {
  all: () => ['public-offer'] as const,
};

const publicSurfaceScopes = {
  hostSurfaces: () => ['public-surfaces'] as const,
  navigation: () => ['public-navigation'] as const,
  courseStructure: (courseId: string) => ['public-course-structure', courseId] as const,
  spaceFeed: (spaceId: string, limit?: number) =>
    ['public-space-feed', spaceId, limit ?? null] as const,
  spaceFeedPages: (spaceId: string) => ['public-space-feed-pages', spaceId] as const,
  spaceThread: (spaceId: string, postId: string) =>
    ['public-space-thread', spaceId, postId] as const,
  spaceEvents: (spaceId: string, scope?: string) =>
    ['public-space-events', spaceId, scope ?? null] as const,
  spaceEvent: (spaceId: string, eventId: string) =>
    ['public-space-event', spaceId, eventId] as const,
};

const authConfigScopes = {
  all: () => ['auth-config'] as const,
};

const memberBillingOrdersScopes = {
  all: () => ['member-billing-orders'] as const,
};

const productsScopes = {
  all: () => ['products'] as const,
  lists: () => ['products', 'list'] as const,
  issues: () => ['products', 'issues'] as const,
};

const productPricesScopes = {
  all: () => ['product-prices'] as const,
  list: (productId: string) => ['product-prices', 'list', productId] as const,
};

const productStockScopes = {
  all: () => ['product-stock'] as const,
  detail: (productId: string) => ['product-stock', 'detail', productId] as const,
};

const productDownloadsScopes = {
  all: () => ['product-downloads'] as const,
  list: (productId: string) => ['product-downloads', 'list', productId] as const,
};

const imageAssetsScopes = {
  all: () => ['image-assets'] as const,
};

const orderListsScope = ['sales', 'orders'] as const;

const salesScopes = {
  all: () => ['sales'] as const,
  orders: (input: OrdersListQueryInput) => [...orderListsScope, input] as const,
  order: (id: string) => ['sales', 'order', id] as const,
  refundPreview: (id: string) => ['sales', 'order', id, 'refund-preview'] as const,
  export: (format: OrderExportFormat, input: OrdersExportQueryInput) => ['sales', 'export', format, input] as const,
  summary: () => ['sales', 'summary'] as const,
  reconciliation: (input: OrdersReconciliationQueryInput) =>
    ['sales', 'reconciliation', input] as const,
  rejectedPayments: (input: PaymentEventRejectionsQueryInput) =>
    ['sales', 'rejected-payments', input] as const,
};

const couponScopes = {
  all: () => ['coupons'] as const,
  options: () => ['coupons', 'options'] as const,
  list: (input: CouponStatsQueryInput) => ['coupons', 'list', input] as const,
  detail: (id: string) => ['coupons', 'detail', id] as const,
  export: (input: CouponStatsExportQueryInput) => ['coupons', 'export', input] as const,
};

const myProductsScopes = {
  all: () => ['my-products'] as const,
};

const memberNavigationScopes = {
  all: () => ['member-navigation'] as const,
};

const memberHomeFeedScopes = {
  all: () => ['member-home-feed'] as const,
  page: (limit?: number) => ['member-home-feed', 'page', limit ?? null] as const,
};

const membersScopes = {
  all: () => ['members'] as const,
  export: (format: MemberExportFormat) => ['members', 'export', format] as const,
  grants: (memberId: string) => ['members', 'grants', memberId] as const,
  commerce: (memberId: string) => ['members', 'commerce', memberId] as const,
  timeline: (memberId: string) => ['members', 'timeline', memberId] as const,
  learningSummary: (memberId: string) => ['members', 'learning-summary', memberId] as const,
  auditEvents: (input: TenantAuditEventsQueryInput) => ['members', 'audit-events', input] as const,
};

const authScopes = {
  all: () => ['auth'] as const,
  magicLink: (email: string) => ['auth', 'dev-magic-link', email] as const,
};

const tenantSecretsScopes = {
  all: () => ['tenant-secrets'] as const,
  lists: () => ['tenant-secrets', 'list'] as const,
};

const apiKeyScopes = {
  all: () => ['api-keys'] as const,
  lists: () => ['api-keys', 'list'] as const,
  audit: (input: ApiKeyImportAuditQuery) => ['api-keys', 'audit', input] as const,
};

const bunnyScopes = {
  all: () => ['bunny'] as const,
  videos: (search: string, page: number) => ['bunny', 'videos', search, page] as const,
};

const tenantSettingsScopes = {
  all: () => ['tenant-settings'] as const,
  member: () => ['tenant-settings', 'member'] as const,
};

const tenantRoutingScopes = {
  all: () => ['tenant-routing'] as const,
};

const surfaceAssignmentScopes = {
  all: () => ['surface-assignments'] as const,
};

const tenantRedirectScopes = {
  all: () => ['tenant-redirects'] as const,
  list: (query: TenantRedirectsQueryInput) => ['tenant-redirects', 'list', query] as const,
};

const onboardingScopes = {
  all: () => ['onboarding'] as const,
};

const tenantSetupScopes = {
  all: () => ['tenant-setup'] as const,
};

const coursesScopes = {
  all: () => ['courses'] as const,
  lists: () => ['courses', 'list'] as const,
};

const modulesScopes = {
  all: () => ['modules'] as const,
};

const contentHistoryScopes = {
  all: () => ['content-history'] as const,
  list: (courseId: string) => ['content-history', 'list', courseId] as const,
  version: (versionId: string) => ['content-history', 'version', versionId] as const,
};

const lessonsScopes = {
  all: () => ['lessons'] as const,
  references: (lessonId: string) => ['lessons', 'references', lessonId] as const,
  attachments: (lessonId: string) => ['lessons', 'attachments', lessonId] as const,
};

const studentScopes = {
  all: () => ['student'] as const,
  courses: () => ['student', 'courses'] as const,
  courseStructure: (courseId: string) => ['student', 'course-structure', courseId] as const,
  lesson: (lessonId: string) => ['student', 'lesson', lessonId] as const,
  attachments: (lessonId: string) => ['student', 'attachments', lessonId] as const,
  nextLesson: (lessonId: string) => ['student', 'next-lesson', lessonId] as const,
  progress: (courseId: string) => ['student', 'progress', courseId] as const,
};

const discussionScopes = {
  all: () => ['discussion'] as const,
  lesson: (lessonId: string, limit?: number) => ['discussion', 'lesson', lessonId, limit ?? null] as const,
  thread: (contextId: string, postId: string) => ['discussion', 'thread', contextId, postId] as const,
  search: (query: string, lessonIds: readonly string[], spaceIds: readonly string[]) =>
    ['discussion', 'search', query, lessonIds.join(','), spaceIds.join(',')] as const,
};

const spacesScopes = {
  all: () => ['spaces'] as const,
  lists: () => ['spaces', 'list'] as const,
  staff: () => ['spaces', 'staff'] as const,
  feed: (spaceId: string, limit?: number) => ['spaces', 'feed', spaceId, limit ?? null] as const,
  feedPages: (spaceId: string) => ['spaces', 'feed-pages', spaceId] as const,
};

const reportScopes = {
  all: () => ['reports'] as const,
  list: (input: ReportsListInput) => ['reports', 'list', input] as const,
};

const dmReportScopes = {
  all: () => ['dm-reports'] as const,
  list: (input: DmReportsListInput) => ['dm-reports', 'list', input] as const,
};

const notificationScopes = {
  all: () => ['notifications'] as const,
  list: () => ['notifications', 'list'] as const,
  page: (input: NotificationsPageInput) => ['notifications', 'page', input] as const,
  unread: () => ['notifications', 'unread'] as const,
};

const messagesScopes = {
  all: () => ['messages'] as const,
  list: (limit?: number) => ['messages', 'list', limit ?? null] as const,
  thread: (conversationId: string, limit?: number) =>
    ['messages', 'thread', conversationId, limit ?? null] as const,
  unread: () => ['messages', 'unread'] as const,
};

const eventsScopes = {
  all: () => ['events'] as const,
  bySpace: (input: EventsBySpaceInput) => ['events', 'space', input] as const,
  detail: (eventId: string) => ['events', 'detail', eventId] as const,
  upcoming: (limit?: number) => ['events', 'upcoming', limit ?? null] as const,
  ics: (eventId: string) => ['events', 'ics', eventId] as const,
};

const marketingScopes = {
  all: () => ['marketing'] as const,
  campaigns: () => ['marketing', 'campaigns'] as const,
  campaign: (id: string) => ['marketing', 'campaigns', id] as const,
  consents: () => ['marketing', 'consents'] as const,
  consent: (id: string) => ['marketing', 'consents', id] as const,
  documents: () => ['marketing', 'documents'] as const,
  document: (id: string) => ['marketing', 'documents', id] as const,
  layouts: () => ['marketing', 'layouts'] as const,
  settings: () => ['marketing', 'settings'] as const,
  identities: () => ['marketing', 'ses-identities'] as const,
  reputation: () => ['marketing', 'reputation'] as const,
  sends: (input: EmailSendsQueryInput) => ['marketing', 'sends', input] as const,
  send: (kind: 'transactional' | 'marketing', id: string, context?: EmailSendPersonContext) =>
    context === undefined ? ['marketing', 'sends', kind, id] as const : ['marketing', 'sends', kind, id, context] as const,
  memberSends: (memberId: string) => ['marketing', 'member-sends', memberId] as const,
  sendsExport: (input: EmailSendsExportQueryInput) => ['marketing', 'sends-export', input] as const,
  schedulerRuns: (input: SchedulerRunsQueryInput) => ['marketing', 'scheduler-runs', input] as const,
  schedulerRun: (id: string) => ['marketing', 'scheduler-runs', id] as const,
};

export const marketingCampaignsQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.campaigns(), call: ({ signal }) => api.listMarketingCampaigns(signal),
});
export const marketingCampaignQuery = (api: ApiClient, id: string) => defineQuery({
  queryKey: marketingScopes.campaign(id), call: ({ signal }) => api.getMarketingCampaign(id, signal),
});
export const createMarketingCampaignMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'create'], call: (input: MarketingCampaignCreateInput) => api.createMarketingCampaign(input),
});
export const updateMarketingCampaignMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'update'], call: (input: MarketingCampaignUpdateInput) => api.updateMarketingCampaign(input),
});
export const scheduleMarketingCampaignMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'schedule'], call: (input: MarketingCampaignScheduleInput) => api.scheduleMarketingCampaign(input),
});
export const marketingCampaignActionMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'action'], call: (input: MarketingCampaignActionInput) => api.actOnMarketingCampaign(input),
});
export const marketingCampaignUncertainQuery = (api: ApiClient, id: string) => defineQuery({
  queryKey: [...marketingScopes.campaign(id), 'uncertain'], call: ({ signal }) => api.getMarketingCampaignUncertain(id, signal),
});
export const resolveMarketingCampaignUncertainMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'uncertain'], call: (input: MarketingCampaignUncertainInput) => api.resolveMarketingCampaignUncertain(input),
});
export const testMarketingCampaignMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'test'], call: (input: { campaignId: string }) => api.testMarketingCampaign(input),
});
export const previewMarketingAudienceMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.campaigns(), 'audience'], call: (input: MarketingAudiencePreviewInput) => api.previewMarketingAudience(input),
});
export const marketingConsentsQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.consents(), call: ({ signal }) => api.listMarketingConsentDefinitions(signal),
});
export const marketingConsentQuery = (api: ApiClient, id: string) => defineQuery({
  queryKey: marketingScopes.consent(id), call: ({ signal }) => api.getMarketingConsentDefinition(id, signal),
});
export const createMarketingConsentMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.consents(), 'create'], call: (input: MarketingConsentDefinitionCreateInput) => api.createMarketingConsentDefinition(input),
});
export const updateMarketingConsentMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.consents(), 'update'], call: (input: MarketingConsentDefinitionUpdateInput) => api.updateMarketingConsentDefinition(input),
});
export const marketingDocumentsQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.documents(), call: ({ signal }) => api.listMarketingDocuments(signal),
});
export const marketingDocumentQuery = (api: ApiClient, id: string) => defineQuery({
  queryKey: marketingScopes.document(id), call: ({ signal }) => api.getMarketingDocument(id, signal),
});
export const createMarketingDocumentMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.documents(), 'create'], call: (input: MarketingDocumentCreateInput) => api.createMarketingDocument(input),
});
export const updateMarketingDocumentMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.documents(), 'update'], call: (input: MarketingDocumentUpdateInput) => api.updateMarketingDocument(input),
});
export const publishMarketingDocumentMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.documents(), 'publish'], call: (input: MarketingDocumentPublishInput) => api.publishMarketingDocument(input),
});
export const marketingLayoutsQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.layouts(), call: ({ signal }) => api.listMarketingLayouts(signal),
});
export const saveMarketingLayoutMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.layouts(), 'save'], call: (input: MarketingLayoutSaveInput) => api.saveMarketingLayout(input),
});
export const marketingSesSettingsQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.settings(), call: ({ signal }) => api.getMarketingSesSettings(signal),
});
export const pollMarketingSesOnboardingMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.settings(), 'onboarding'],
  call: api.pollMarketingSesOnboarding,
});
export const marketingSesIdentitiesQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.identities(), call: ({ signal }) => api.listMarketingSesIdentities(signal),
});
export const startMarketingSesIdentityMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.settings(), 'identity'],
  call: (input: MarketingSesIdentityStartInput) => api.startMarketingSesIdentity(input),
});
export const provisionMarketingSesMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.settings(), 'provision'],
  call: api.provisionMarketingSes,
});
export const testMarketingSesSimulatorMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.settings(), 'simulator'],
  call: api.testMarketingSesSimulator,
});
export const marketingReputationQuery = (api: ApiClient) => defineQuery({
  queryKey: marketingScopes.reputation(), call: ({ signal }) => api.getMarketingReputation(signal),
});
export const updateMarketingSesSettingsMutation = (api: ApiClient) => defineMutation({
  mutationKey: [...marketingScopes.settings(), 'update'], call: (input: MarketingSesSettingsUpdateInput) => api.updateMarketingSesSettings(input),
});
export const emailSendsQuery = (api: ApiClient, input: EmailSendsQueryInput) => defineQuery({
  queryKey: marketingScopes.sends(input), call: ({ signal }) => api.listEmailSends(input, signal),
});
export const emailSendQuery = (api: ApiClient, kind: 'transactional' | 'marketing', id: string, context?: EmailSendPersonContext) => defineQuery({
  queryKey: marketingScopes.send(kind, id, context),
  ...(context === undefined ? {} : { gcTime: 0, staleTime: 0, refetchOnWindowFocus: false }),
  call: ({ signal }) => api.getEmailSend(kind, id, context, signal),
});
export const memberEmailSendsQuery = (api: ApiClient, memberId: string) => defineQuery({
  queryKey: marketingScopes.memberSends(memberId), call: ({ signal }) => api.listMemberEmailSends(memberId, signal),
});
export const emailSendsExportQuery = (api: ApiClient, input: EmailSendsExportQueryInput) => defineQuery({
  queryKey: marketingScopes.sendsExport(input),
  staleTime: 0,
  gcTime: 0,
  call: ({ signal }) => api.exportEmailSends(input, signal),
});

export const schedulerRunsQuery = (api: ApiClient, input: SchedulerRunsQueryInput) => defineQuery({
  queryKey: marketingScopes.schedulerRuns(input),
  call: ({ signal }) => api.listTenantSchedulerRuns(input, signal),
});

export const schedulerRunQuery = (api: ApiClient, id: string) => defineQuery({
  queryKey: marketingScopes.schedulerRun(id),
  call: ({ signal }) => api.getTenantSchedulerRun(id, signal),
});

export const marketingInvalidates = () => ({ queryKey: marketingScopes.all() });

export const meQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: meScopes.all(),
    call: ({ signal }) => api.me(signal),
  });

export const meInvalidates = () => ({ queryKey: meScopes.all() });

export const updateMyProfileMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: meScopes.profile(),
    call: (input: MeProfileUpdateInput) => api.updateMyProfile(input),
  });

export const uploadAvatarMutation = (
  api: ApiClient,
): MutationDescriptor<{ url: string }, ImageAssetFileUpload> =>
  defineMutation({
    mutationKey: meScopes.avatar('upload'),
    call: (input: ImageAssetFileUpload) => api.uploadAvatar(input),
  });

export const removeAvatarMutation = (api: ApiClient): MutationDescriptor<{ removed: true }, void> =>
  defineMutation({
    mutationKey: meScopes.avatar('remove'),
    call: () => api.removeAvatar(),
  });

export const healthQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: healthScopes.all(),
    call: ({ signal }) => api.health(signal),
  });

export const tenantsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantsScopes.all(),
    call: ({ signal }) => api.listTenants(signal),
  });

export const publicOfferQuery = (api: ApiClient, productRef?: string) =>
  defineQuery({
    queryKey: productRef === undefined ? publicOfferScopes.all() : [...publicOfferScopes.all(), productRef],
    call: ({ signal }) => api.publicOffer(signal, productRef),
  });

export const publicOfferInvalidates = () => ({ queryKey: publicOfferScopes.all() });

export const publicSurfacesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: publicSurfaceScopes.hostSurfaces(),
    call: ({ signal }) => api.publicSurfaces(signal),
  });

export const publicSurfacesInvalidates = () => ({ queryKey: publicSurfaceScopes.hostSurfaces() });

export const publicNavigationQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: publicSurfaceScopes.navigation(),
    call: ({ signal }) => api.publicNavigation(signal),
  });

export const publicCourseStructureQuery = (api: ApiClient, courseId: string) =>
  defineQuery({
    queryKey: publicSurfaceScopes.courseStructure(courseId),
    call: ({ signal }) => api.publicCourseStructure(courseId, signal),
  });

export const publicSpaceFeedQuery = (api: ApiClient, input: SpaceFeedGetInput) =>
  defineQuery({
    queryKey: publicSurfaceScopes.spaceFeed(input.spaceId, input.limit),
    call: ({ signal }) => api.publicSpaceFeed(input, signal),
  });

export const publicSpaceFeedPagesQuery = (api: ApiClient, spaceId: string) =>
  defineCursorQuery({
    queryKey: publicSurfaceScopes.spaceFeedPages(spaceId),
    call: ({ signal, pageParam }) => api.publicSpaceFeed({
      spaceId, ...(pageParam === undefined ? {} : { cursor: pageParam }),
    }, signal),
    nextCursor: (page) => page.feed.nextCursor,
  });

export const publicSpaceThreadQuery = (api: ApiClient, input: PublicSpaceThreadGetInput) =>
  defineQuery({
    queryKey: publicSurfaceScopes.spaceThread(input.spaceId, input.postId),
    call: ({ signal }) => api.publicSpaceThread(input, signal),
  });

export const publicSpaceEventsQuery = (api: ApiClient, input: EventsBySpaceInput) =>
  defineQuery({
    queryKey: publicSurfaceScopes.spaceEvents(input.spaceId, input.scope),
    call: ({ signal }) => api.publicSpaceEvents(input, signal),
  });

export const publicSpaceEventQuery = (api: ApiClient, input: PublicSpaceEventInput) =>
  defineQuery({
    queryKey: publicSurfaceScopes.spaceEvent(input.spaceId, input.eventId),
    call: ({ signal }) => api.publicSpaceEvent(input, signal),
  });

export const publicCheckoutSessionStatusQuery = (api: ApiClient, sessionId: string, locale?: Language) =>
  defineQuery({
    queryKey: ['checkout-session-status', sessionId, locale ?? 'en'] as const,
    call: ({ signal }) => api.publicCheckoutSessionStatus(sessionId, signal, locale),
  });

const PAYMENT_CONFIG_KEY = ['payment-config'] as const;

export const publicPaymentConfigQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: PAYMENT_CONFIG_KEY,
    call: ({ signal }) => api.publicPaymentConfig(signal),
  });

export const publicPaymentConfigInvalidates = () => ({ queryKey: PAYMENT_CONFIG_KEY });

export const publicParcelLockerQuery = (api: ApiClient, code: string) =>
  defineQuery({
    queryKey: ['parcel-locker', code] as const,
    call: ({ signal }) => api.publicParcelLocker(code, signal),
    retry: false,
    networkMode: 'always',
    meta: { background: true },
  });

export const removeStripeTestModeMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: ['stripe-test-remove'] as const, call: () => api.removeStripeTestMode() });

export const stripeTestSessionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['stripe-test-session'] as const,
    call: (input: { enabled: boolean }) => api.setStripeTestSession(input),
  });

export const checkoutTestTokenMintMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-test-token-mint'] as const,
    call: (input: { productId: string }) => api.mintCheckoutTestToken(input),
  });

export const checkoutTestTokenRedeemMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-test-token-redeem'] as const,
    call: (input: { token: string }) => api.redeemCheckoutTestToken(input),
  });

export const createCheckoutSessionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-session'] as const,
    call: (input: CheckoutSessionRequest) => api.createCheckoutSession(input),
  });

export const retireInlineCheckoutMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-session', 'inline-retire'] as const,
    call: (input: CheckoutInlineRetireRequest) => api.retireInlineCheckout(input),
    retry: false,
  });

export const lookupCheckoutBillingMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-billing-lookup'] as const,
    call: ({ nip, signal }: { nip: string; signal: AbortSignal }) => api.lookupCheckoutBilling({ nip }, signal),
    retry: false,
    networkMode: 'always',
    gcTime: 0,
  });

export const validateCouponForCheckoutMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['coupon-checkout-validation'] as const,
    call: (input: CouponCheckoutValidationRequest) => api.validateCouponForCheckout(input),
  });

export const createCartCheckoutSessionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['checkout-session', 'cart'] as const,
    call: (input: CheckoutCartSessionRequest) => api.createCartCheckoutSession(input),
  });

export const validateCartCouponForCheckoutMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['coupon-checkout-validation', 'cart'] as const,
    call: (input: CouponCartCheckoutValidationRequest) => api.validateCartCouponForCheckout(input),
  });

export const recordTermsConsentMutation = (
  api: ApiClient,
): MutationDescriptor<{ recorded: boolean }, { accepted: boolean }> =>
  defineMutation({
    mutationKey: ['terms-consent'] as const,
    call: (input) => api.recordTermsConsent(input),
  });

export const authConfigQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: authConfigScopes.all(),
    call: ({ signal }) => api.authConfig(signal),
  });

export const resolveSignInMethodsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['sign-in-methods'] as const,
    call: (input: AuthResolveRequest) => api.resolveSignInMethods(input),
  });

export const createTenantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantsScopes.all(), 'create'],
    call: (input: TenantCreateInput) => api.createTenant(input),
  });

export const productsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: productsScopes.lists(),
    call: ({ signal }) => api.listProducts(signal),
  });

export const createProductMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'create'],
    call: (input: NewProductInput) => api.createProduct(input),
  });

export const publishProductMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'publish'],
    call: (input: ProductsPublishInput) => api.publishProduct(input),
  });

export const unpublishProductMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'unpublish'],
    call: (input: ProductsUnpublishInput) => api.unpublishProduct(input),
  });

export const updateProductMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'update'],
    call: (input: ProductsUpdateInput) => api.updateProduct(input),
  });

export const myProductsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: myProductsScopes.all(),
    call: ({ signal }) => api.myProducts(signal),
  });

export const memberNavigationQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: memberNavigationScopes.all(),
    call: ({ signal }) => api.memberNavigation(signal),
  });

export const memberHomeFeedQuery = (api: ApiClient, input: MemberHomeFeedGetInput) =>
  defineQuery({
    queryKey: memberHomeFeedScopes.page(input.limit),
    call: ({ signal }) => api.memberHomeFeed(input, signal),
  });

export const membersQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: membersScopes.all(),
    call: ({ signal }) => api.listMembers(signal),
  });

export const productPricesQuery = (api: ApiClient, productId: string) =>
  defineQuery({
    queryKey: productPricesScopes.list(productId),
    call: ({ signal }) => api.listProductPrices(productId, signal),
  });

export const productPricesInvalidates = (productId: string) => ({
  queryKey: productPricesScopes.list(productId),
});

export const createProductPriceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productPricesScopes.all(), 'create'],
    call: (input: ProductPriceCreateInput) => api.createProductPrice(input),
  });

export const deactivateProductPriceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productPricesScopes.all(), 'deactivate'],
    call: (input: ProductPriceDeactivateInput) => api.deactivateProductPrice(input),
  });

export const productStockQuery = (api: ApiClient, productId: string) =>
  defineQuery({
    queryKey: productStockScopes.detail(productId),
    call: ({ signal }) => api.getProductStock(productId, signal),
  });

export const productStockInvalidates = (productId: string) => ({
  queryKey: productStockScopes.detail(productId),
});

export const enableProductStockMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productStockScopes.all(), 'enable'],
    call: (input: ProductStockEnableInput) => api.enableProductStock(input),
  });

export const adjustProductStockMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productStockScopes.all(), 'adjust'],
    call: (input: ProductStockAdjustInput) => api.adjustProductStock(input),
  });

export const setProductStockThresholdMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productStockScopes.all(), 'threshold'],
    call: (input: ProductStockThresholdInput) => api.setProductStockThreshold(input),
  });

export const productDownloadAssetsQuery = (api: ApiClient, productId: string) =>
  defineQuery({
    queryKey: productDownloadsScopes.list(productId),
    call: ({ signal }) => api.listProductDownloadAssets(productId, signal),
  });

export const uploadProductDownloadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productDownloadsScopes.all(), 'upload'],
    call: (input: ProductDownloadFileUpload) => api.uploadProductDownload(input),
  });

export const uploadCourseCoverMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...imageAssetsScopes.all(), 'course-cover', 'upload'],
    call: (input: ImageAssetFileUpload) => api.uploadCourseCover(input),
  });

export const uploadProductCoverMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...imageAssetsScopes.all(), 'product-cover', 'upload'],
    call: (input: ImageAssetFileUpload) => api.uploadProductCover(input),
  });

export const uploadProductImageMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...imageAssetsScopes.all(), 'product-image', 'upload'],
    call: (input: ImageAssetFileUpload) => api.uploadProductImage(input),
  });

export const uploadBrandingAssetMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...imageAssetsScopes.all(), 'branding', 'upload'],
    call: (input: ImageAssetFileUpload) => api.uploadBrandingAsset(input),
  });

export const deleteProductDownloadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productDownloadsScopes.all(), 'delete'],
    call: (input: { productId: string; assetId: string }) => api.deleteProductDownload(input),
  });

export const productDownloadAssetsInvalidates = (productId: string) => ({
  queryKey: productDownloadsScopes.list(productId),
});

export const ordersQuery = (api: ApiClient, input: OrdersListQueryInput) =>
  defineQuery({
    queryKey: salesScopes.orders(input),
    call: ({ signal }) => api.listOrders(input, signal),
  });

export const orderReconciliationQuery = (
  api: ApiClient,
  input: OrdersReconciliationQueryInput = {},
) =>
  defineQuery({
    queryKey: salesScopes.reconciliation(input),
    call: ({ signal }) => api.listOrderReconciliation(input, signal),
  });

export const paymentEventRejectionsQuery = (
  api: ApiClient,
  input: PaymentEventRejectionsQueryInput = {},
) =>
  defineQuery({
    queryKey: salesScopes.rejectedPayments(input),
    call: ({ signal }) => api.listPaymentEventRejections(input, signal),
  });

export const memberBillingOrdersQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: memberBillingOrdersScopes.all(),
    call: ({ signal }) => api.listMemberBillingOrders(1, 25, signal),
  });

export const ordersInvalidates = (scope: 'all' | 'list' = 'all') => ({ queryKey: scope === 'list' ? orderListsScope : salesScopes.all() });

export const orderQuery = (api: ApiClient, id: string) =>
  defineQuery({
    queryKey: salesScopes.order(id),
    call: ({ signal }) => api.getOrder(id, signal),
  });

export const orderVatDecisionQuery = (api: ApiClient, orderId: string) =>
  defineQuery({
    queryKey: [...salesScopes.order(orderId), 'vat-decision'],
    call: ({ signal }) => api.orderVatDecision(orderId, signal),
  });

export const ossThresholdCounterQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: [...salesScopes.all(), 'oss-threshold'],
    staleTime: 0,
    call: ({ signal }) => api.ossThresholdCounter(signal),
  });

export const orderRefundPreviewQuery = (api: ApiClient, orderId: string) =>
  defineQuery({
    queryKey: salesScopes.refundPreview(orderId),
    staleTime: 0,
    call: ({ signal }) => api.orderRefundPreview({ orderId }, signal),
  });

export const createOrderRefundMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'refund'],
    call: (input: Parameters<ApiClient['createOrderRefund']>[0]) => api.createOrderRefund(input),
  });

export const shipOrderAnywayMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'ship-anyway'],
    call: (orderId: string) => api.shipOrderAnyway({ orderId }),
  });

export const lookupOrderBillingMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'billing-lookup'],
    call: ({ orderId, signal }: { orderId: string; signal: AbortSignal }) => api.lookupOrderBilling(orderId, signal),
    retry: false,
    networkMode: 'always',
    gcTime: 0,
  });

export const correctInvoiceBillingMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'billing-correction'],
    call: (input: Parameters<ApiClient['correctInvoiceBilling']>[0]) => api.correctInvoiceBilling(input),
  });

export const issueInvoiceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'invoice'],
    call: (orderId: string) => api.issueInvoice(orderId),
  });

export const sendInvoiceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'invoice-send'],
    call: (orderId: string) => api.sendInvoice(orderId),
  });

export const previewKsefInvoiceQuery = (api: ApiClient, orderId: string) =>
  defineQuery({
    queryKey: [...salesScopes.all(), 'invoice-preview', orderId],
    call: ({ signal }) => api.previewKsefInvoice(orderId, signal),
  });

export const downloadKsefInvoicePreviewQuery = (api: ApiClient, orderId: string) =>
  defineQuery({
    queryKey: [...salesScopes.all(), 'invoice-preview-pdf', orderId],
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.downloadKsefInvoicePreview(orderId, signal),
  });

export const refreshInvoiceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...salesScopes.all(), 'invoice-refresh'],
    call: (invoiceId: string) => api.refreshInvoice(invoiceId),
  });

export const consumerSalesSummaryQuery = (api: ApiClient, input: ConsumerSalesQuery) =>
  defineQuery({
    queryKey: [...salesScopes.all(), 'consumer-sales-summary', input],
    staleTime: 0,
    call: ({ signal }) => api.consumerSalesSummary(input, signal),
  });

export const consumerSalesExportQuery = (api: ApiClient, input: ConsumerSalesQuery) =>
  defineQuery({
    queryKey: [...salesScopes.all(), 'consumer-sales-export', input],
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.exportConsumerSales(input, signal),
  });

export const ordersExportQuery = (api: ApiClient, input: OrdersExportQueryInput) =>
  defineQuery({
    queryKey: salesScopes.export(input.format, input),
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.exportOrders(input, signal),
  });

export const salesSummaryQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: salesScopes.summary(),
    call: ({ signal }) => api.salesSummary(signal),
  });

export const couponStatsQuery = (api: ApiClient, input: CouponStatsQueryInput) =>
  defineQuery({
    queryKey: couponScopes.list(input),
    call: ({ signal }) => api.listCouponStats(input, signal),
  });

export const couponOptionsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: couponScopes.options(),
    call: ({ signal }) => api.listCouponOptions(signal),
  });

export const couponStatsDetailQuery = (api: ApiClient, id: string) =>
  defineQuery({
    queryKey: couponScopes.detail(id),
    call: ({ signal }) => api.getCouponStats(id, signal),
  });

export const couponStatsExportQuery = (api: ApiClient, input: CouponStatsExportQueryInput) =>
  defineQuery({
    queryKey: couponScopes.export(input),
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.exportCouponStats(input, signal),
  });

export const createCouponMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...couponScopes.all(), 'create'],
    call: (input: CouponCreateRequest) => api.createCoupon(input),
  });

export const archiveCouponMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...couponScopes.all(), 'archive'],
    call: (input: CouponArchiveRequest) => api.archiveCoupon(input),
  });

export const couponsInvalidates = () => ({ queryKey: couponScopes.all() });

export const membersExportQuery = (api: ApiClient, format: MemberExportFormat) =>
  defineQuery({
    queryKey: membersScopes.export(format),
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.exportMembers(format, signal),
  });

export const myDataExportQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: ['my-data-export'],
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.exportMyData(signal),
  });

const accountSessionsKey = ['account-sessions'];

export const accountSessionsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: accountSessionsKey,
    call: ({ signal }) => api.listAccountSessions(signal),
  });

export const accountSessionsInvalidates = () => ({ queryKey: accountSessionsKey });

export const revokeAccountSessionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...accountSessionsKey, 'revoke'],
    call: (input: AccountSessionRevokeInput) => api.revokeAccountSession(input),
  });

export const revokeOtherAccountSessionsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...accountSessionsKey, 'revoke-others'],
    call: () => api.revokeOtherAccountSessions(),
  });

export const requestAccountEmailChangeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['account-email-change', 'request'],
    call: (input: AccountEmailChangeRequestInput) => api.requestAccountEmailChange(input),
  });

export const confirmAccountEmailChangeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['account-email-change', 'confirm'],
    call: (input: AccountEmailChangeConfirmInput) => api.confirmAccountEmailChange(input),
  });

export const myErasureRequestQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: ['my-erasure-request'],
    call: ({ signal }) => api.getMyErasureRequest(signal),
  });

export const requestMyErasureMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['my-erasure-request', 'create'],
    call: (input: MemberErasureRequestCreateInput) => api.requestMyErasure(input),
  });

export const cancelMyErasureRequestMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['my-erasure-request', 'cancel'],
    call: () => api.cancelMyErasureRequest(),
  });

export const erasureRequestsQuery = (
  api: ApiClient,
  input: MemberErasureRequestsQueryInput,
) =>
  defineQuery({
    queryKey: ['erasure-requests', input],
    call: ({ signal }) => api.listErasureRequests(input, signal),
  });

export const rejectErasureRequestMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['erasure-requests', 'reject'],
    call: (input: { requestId: string; note: string }) =>
      api.rejectErasureRequest(input.requestId, input.note),
  });

export const createMemberMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'create'],
    call: (input: MemberCreateInput) => api.createMember(input),
  });

export const removeMemberMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'remove'],
    call: (input: MemberRemoveInput) => api.removeMember(input),
  });

export const memberGrantsQuery = (api: ApiClient, memberId: string) =>
  defineQuery({
    queryKey: membersScopes.grants(memberId),
    call: ({ signal }) => api.listMemberGrants(memberId, signal),
  });

export const subscriptionCancellationHistoryQuery = (api: ApiClient, subscriptionId: string, before?: string) => defineQuery({
  queryKey: ['subscription-cancellations', subscriptionId, before] as const,
  call: ({ signal }) => api.subscriptionCancellations(subscriptionId, before, signal),
});
export const subscriptionCancelPreviewQuery = (api: ApiClient, subscriptionId: string, selection: Parameters<ApiClient['subscriptionCancelPreview']>[1]) => defineQuery({
  queryKey: ['subscription-cancel-preview', subscriptionId, selection] as const,
  staleTime: 0,
  retry: false,
  call: ({ signal }) => api.subscriptionCancelPreview(subscriptionId, selection, signal),
});
export const createSubscriptionCancellationMutation = (api: ApiClient) => defineMutation({
  mutationKey: ['subscription-cancel-write'],
  retry: false,
  call: (input: { subscriptionId: string; decision: Parameters<ApiClient['createSubscriptionCancellation']>[1] }) => api.createSubscriptionCancellation(input.subscriptionId, input.decision),
});

export const memberCommerceQuery = (api: ApiClient, memberId: string) =>
  defineQuery({
    queryKey: membersScopes.commerce(memberId),
    call: ({ signal }) => api.memberCommerce(memberId, signal),
  });

export const memberTimelineQuery = (api: ApiClient, memberId: string) =>
  defineQuery({
    queryKey: membersScopes.timeline(memberId),
    call: ({ signal }) => api.memberTimeline(memberId, signal),
  });

export const memberLearningSummaryQuery = (api: ApiClient, memberId: string) =>
  defineQuery({
    queryKey: membersScopes.learningSummary(memberId),
    call: ({ signal }) => api.memberLearningSummary(memberId, signal),
  });

export const resetMemberProgressMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'reset-progress'],
    call: (input: MemberProgressResetInput) => api.resetMemberProgress(input),
  });

export const grantProductToMemberMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'grant'],
    call: (input: GrantCreateInput) => api.grantProductToMember(input),
  });

export const revokeGrantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'revoke-grant'],
    call: (input: GrantRevokeInput) => api.revokeGrant(input),
  });

export const simulatePurchaseMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...myProductsScopes.all(), 'simulate-purchase'],
    call: (input: SimulatePurchaseInput) => api.simulatePurchase(input),
  });

export const devMagicLinkQuery = (api: ApiClient, email: string) =>
  defineQuery({
    queryKey: authScopes.magicLink(email),
    call: ({ signal }) => api.devMagicLink(email, signal),
  });

export const coursesQuery = (api: ApiClient, query?: { archived?: boolean }) =>
  defineQuery({
    queryKey: query?.archived === true ? [...coursesScopes.lists(), 'archived'] : coursesScopes.lists(),
    call: ({ signal }) => api.listCourses(signal, query),
  });

export const archiveCourseMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...coursesScopes.all(), 'archive'],
    call: (input: { courseId: string }) => api.archiveCourse(input),
  });

export const restoreCourseMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...coursesScopes.all(), 'restore'],
    call: (input: { courseId: string }) => api.restoreCourse(input),
  });

export const deleteProductDraftMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'delete'],
    call: (input: { productId: string }) => api.deleteProductDraft(input),
  });

export const createCourseMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...coursesScopes.all(), 'create'],
    call: (input: CourseCreateInput) => api.createCourse(input),
  });

export const updateCourseMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...coursesScopes.all(), 'update'],
    call: (input: CourseUpdateInput) => api.updateCourse(input),
  });

export const modulesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: modulesScopes.all(),
    call: ({ signal }) => api.listModules(signal),
  });

export const contentHistoryQuery = (
  api: ApiClient,
  input: { courseId: string; limit?: number },
) =>
  defineQuery({
    queryKey: contentHistoryScopes.list(input.courseId),
    call: ({ signal }) => api.listContentHistory(input, signal),
  });

export const staffLessonHistoryQuery = (api: ApiClient, lessonId: string, offset: number, limit: number) =>
  defineQuery({ queryKey: [...contentHistoryScopes.all(), 'lesson', lessonId, offset, limit], call: ({ signal }) => api.staffLessonHistory(lessonId, offset, signal, limit) });

export const markLessonEditionMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...contentHistoryScopes.all(), 'mark-edition'], call: (input: MarkLessonEditionInput) => api.markLessonEdition(input) });

export const unmarkLessonEditionMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...contentHistoryScopes.all(), 'unmark-edition'], call: (input: UnmarkLessonEditionInput) => api.unmarkLessonEdition(input) });

export const contentVersionQuery = (api: ApiClient, versionId: string) =>
  defineQuery({
    queryKey: contentHistoryScopes.version(versionId),
    call: ({ signal }) => api.getContentVersion(versionId, signal),
  });

export const restoreContentVersionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...contentHistoryScopes.all(), 'restore'],
    call: (input: ContentVersionRestoreInput) => api.restoreContentVersion(input),
  });

export const lessonsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: lessonsScopes.all(),
    call: ({ signal }) => api.listLessons(signal),
  });

export const createModuleMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...modulesScopes.all(), 'create'],
    call: (input: ModuleCreateInput) => api.createModule(input),
  });

export const updateModuleMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...modulesScopes.all(), 'update'],
    call: (input: ModuleUpdateInput) => api.updateModule(input),
  });

export const attachModuleMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...modulesScopes.all(), 'attach'],
    call: (input: ModuleAttachInput) => api.attachModuleToCourse(input),
  });

export const detachModuleMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...modulesScopes.all(), 'detach'],
    call: (input: ModuleDetachInput) => api.detachModuleFromCourse(input),
  });

export const createLessonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...lessonsScopes.all(), 'create'],
    call: (input: LessonCreateInput) => api.createLesson(input),
  });

export const updateLessonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...lessonsScopes.all(), 'update'],
    call: (input: LessonUpdateInput) => api.updateLesson(input),
  });

export const lessonReferencesQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: lessonsScopes.references(lessonId),
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.lessonReferences(lessonId, signal),
  });

export const deleteLessonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...lessonsScopes.all(), 'delete'],
    call: (lessonId: string) => api.deleteLesson(lessonId),
  });

export const lessonAttachmentsQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: lessonsScopes.attachments(lessonId),
    call: ({ signal }) => api.listLessonAttachments(lessonId, signal),
  });

export const uploadLessonAttachmentMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...lessonsScopes.all(), 'upload-attachment'],
    call: (input: LessonAttachmentFileUpload) => api.uploadLessonAttachment(input),
  });

export const deleteLessonAttachmentMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...lessonsScopes.all(), 'delete-attachment'],
    call: (input: { lessonId: string; attachmentId: string }) => api.deleteLessonAttachment(input),
  });

export const updateProductAccessItemsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...productsScopes.all(), 'access-items'],
    call: (input: ProductsAccessItemsInput) => api.updateProductAccessItems(input),
  });

export const productAccessIssuesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: productsScopes.issues(),
    call: ({ signal }) => api.listProductAccessIssues(signal),
  });

export const studentCoursesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: studentScopes.courses(),
    call: ({ signal }) => api.studentCourses(signal),
  });

export const courseStructureQuery = (api: ApiClient, courseId: string) =>
  defineQuery({
    queryKey: studentScopes.courseStructure(courseId),
    call: ({ signal }) => api.studentCourseStructure(courseId, signal),
  });

export const studentLessonQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: studentScopes.lesson(lessonId),
    call: ({ signal }) => api.studentLesson(lessonId, signal),
  });

export const studentLessonEditionsQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: [...studentScopes.lesson(lessonId), 'editions'],
    call: ({ signal }) => api.studentLessonEditions(lessonId, signal),
  });

export const studentLessonEditionQuery = (api: ApiClient, lessonId: string, number: string) =>
  defineQuery({
    queryKey: [...studentScopes.lesson(lessonId), 'edition', number],
    call: ({ signal }) => api.studentLessonEdition(lessonId, number, signal),
  });

export const studentLessonPlaybackQuery = (api: ApiClient, lessonId: string, editionNumber?: string) =>
  defineQuery({
    queryKey: [...studentScopes.lesson(lessonId), 'playback', editionNumber ?? null],
    call: ({ signal }) => api.studentLessonPlayback(lessonId, signal, editionNumber),
  });

export const studentLessonAttachmentsQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: studentScopes.attachments(lessonId),
    call: ({ signal }) => api.studentLessonAttachments(lessonId, signal),
  });

export const nextLessonQuery = (api: ApiClient, lessonId: string) =>
  defineQuery({
    queryKey: studentScopes.nextLesson(lessonId),
    call: ({ signal }) => api.nextLesson(lessonId, signal),
  });

export const studentProgressQuery = (api: ApiClient, courseId: string) =>
  defineQuery({
    queryKey: studentScopes.progress(courseId),
    call: ({ signal }) => api.studentProgress(courseId, signal),
  });

export const completeLessonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...studentScopes.all(), 'complete-lesson'],
    call: (input: LessonCompleteInput) => api.completeLesson(input),
  });

export const uncompleteLessonMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...studentScopes.all(), 'uncomplete-lesson'],
    call: (input: LessonUncompleteInput) => api.uncompleteLesson(input),
  });

export const updateLastViewedMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...studentScopes.all(), 'last-viewed'],
    call: (input: LastViewedInput) => api.updateLastViewed(input),
  });

export const discussionQuery = (api: ApiClient, input: DiscussionGetInput) =>
  defineQuery({
    queryKey: discussionScopes.lesson(input.contextId, input.limit),
    call: ({ signal }) => api.discussion(input, signal),
  });

export const discussionThreadQuery = (api: ApiClient, input: DiscussionThreadGetInput) =>
  defineQuery({
    queryKey: discussionScopes.thread(input.contextId, input.postId),
    call: ({ signal }) => api.discussionThread(input, signal),
  });

export const createPostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'create-post'],
    call: (input: PostCreateInput) => api.createPost(input),
  });

export const updatePostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'update-post'],
    call: (input: PostUpdateInput) => api.updatePost(input),
  });

export const purgePostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'purge-post'],
    call: (input: PostDeleteInput) => api.purgePost(input),
  });

export const deletePostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'delete-post'],
    call: (input: PostDeleteInput) => api.deletePost(input),
  });

export const subscribeThreadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'subscribe'],
    call: (input: { rootPostId: string }) => api.subscribeThread(input),
  });

export const muteThreadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...discussionScopes.all(), 'mute'],
    call: (input: { rootPostId: string }) => api.muteThread(input),
  });

export const postsSearchQuery = (api: ApiClient, input: PostsSearchInput) =>
  defineQuery({
    queryKey: discussionScopes.search(input.query, input.lessonIds ?? [], input.spaceIds ?? []),
    call: ({ signal }) => api.searchPosts(input, signal),
  });

export const spacesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: spacesScopes.lists(),
    call: ({ signal }) => api.listSpaces(signal),
  });

export const staffSpacesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: spacesScopes.staff(),
    call: ({ signal }) => api.listStaffSpaces(signal),
  });

export const archiveSpaceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'archive'],
    call: (input: SpaceArchiveInput) => api.archiveSpace(input),
  });

export const createSpaceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'create'],
    call: (input: SpaceCreateInput) => api.createSpace(input),
  });

export const updateSpaceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'update'],
    call: (input: SpaceUpdateInput) => api.updateSpace(input),
  });

export const spaceFeedQuery = (api: ApiClient, input: SpaceFeedGetInput) =>
  defineQuery({
    queryKey: spacesScopes.feed(input.spaceId, input.limit),
    call: ({ signal }) => api.spaceFeed(input, signal),
  });

export const spaceFeedPagesQuery = (api: ApiClient, spaceId: string) =>
  defineCursorQuery({
    queryKey: spacesScopes.feedPages(spaceId),
    call: ({ signal, pageParam }) =>
      api.spaceFeed({ spaceId, ...(pageParam === undefined ? {} : { cursor: pageParam }) }, signal),
    nextCursor: (page) => page.feed.nextCursor,
  });

export const followSpaceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'follow'],
    call: (input: SpaceFollowInput) => api.followSpace(input),
  });

export const unfollowSpaceMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'unfollow'],
    call: (input: SpaceFollowInput) => api.unfollowSpace(input),
  });

export const markSpaceSeenMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'seen'],
    call: (input: SpaceSeenInput) => api.markSpaceSeen(input),
  });

export const reactToPostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'react'],
    call: (input: PostReactInput) => api.reactToPost(input),
  });

export const pinPostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'pin'],
    call: (input: PostPinInput) => api.pinPost(input),
  });

export const reportsQuery = (api: ApiClient, input: ReportsListInput = {}) =>
  defineQuery({
    queryKey: reportScopes.list(input),
    call: ({ signal }) => api.listReports(input, signal),
  });

export const reportPostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'report'],
    call: (input: PostReportInput) => api.reportPost(input),
  });

export const resolveReportMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...reportScopes.all(), 'resolve'],
    call: (input: ReportResolveInput) => api.resolveReport(input),
  });

export const reportsInvalidates = () => ({ queryKey: reportScopes.all() });

export const dmReportsQuery = (api: ApiClient, input: DmReportsListInput = {}) =>
  defineQuery({
    queryKey: dmReportScopes.list(input),
    call: ({ signal }) => api.listDmReports(input, signal),
  });

export const resolveDmReportMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...dmReportScopes.all(), 'resolve'],
    call: (input: DmReportResolveInput) => api.resolveDmReport(input),
  });

export const dmReportsInvalidates = () => ({ queryKey: dmReportScopes.all() });

export const unreactToPostMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...spacesScopes.all(), 'unreact'],
    call: (input: PostReactInput) => api.unreactToPost(input),
  });

export const spacesInvalidates = () => ({ queryKey: spacesScopes.all() });

export const notificationsQuery = (api: ApiClient, input: NotificationsListInput = {}) =>
  defineQuery({
    queryKey: notificationScopes.list(),
    call: ({ signal }) => api.listNotifications(input, signal),
  });

export type NotificationsPageInput = { limit?: number; unread?: boolean };

export const notificationsPageQuery = (api: ApiClient, input: NotificationsPageInput = {}) =>
  defineCursorQuery({
    queryKey: notificationScopes.page(input),
    call: ({ pageParam, signal }) =>
      api.listNotifications(
        { ...input, ...(pageParam === undefined ? {} : { cursor: pageParam }) },
        signal,
      ),
    nextCursor: (page) => page.nextCursor,
  });

export const unreadNotificationsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: notificationScopes.unread(),
    call: ({ signal }) => api.unreadNotificationCount(signal),
  });

export const markNotificationReadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...notificationScopes.all(), 'read'],
    call: (input: NotificationReadInput) => api.markNotificationRead(input),
  });

export const markAllNotificationsReadMutation = (
  api: ApiClient,
): MutationDescriptor<{ read: number }, void> =>
  defineMutation({
    mutationKey: [...notificationScopes.all(), 'read-all'],
    call: () => api.markAllNotificationsRead(),
  });

/** @public */
export const conversationsQuery = (api: ApiClient, input: MessagesListInput = {}) =>
  defineQuery({
    queryKey: messagesScopes.list(input.limit),
    call: ({ signal }) => api.listConversations(input, signal),
  });

/** @public */
export const conversationQuery = (api: ApiClient, input: MessagesThreadInput) =>
  defineQuery({
    queryKey: messagesScopes.thread(input.conversationId, input.limit),
    call: ({ signal }) => api.getConversation(input, signal),
  });

/** @public */
export const unreadMessagesQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: messagesScopes.unread(),
    call: ({ signal }) => api.unreadMessageCount(signal),
  });

/** @public */
export const startConversationMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'start'],
    call: (input: MessagesStartInput) => api.startConversation(input),
  });

/** @public */
export const sendMessageMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'send'],
    call: (input: MessagesSendInput) => api.sendMessage(input),
  });

/** @public */
export const markConversationReadMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'read'],
    call: (input: MessagesReadInput) => api.markConversationRead(input),
  });

/** @public */
export const blockConversationParticipantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'block'],
    call: (input: MessagesBlockInput) => api.blockConversationParticipant(input),
  });

/** @public */
export const unblockConversationParticipantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'unblock'],
    call: (input: MessagesBlockInput) => api.unblockConversationParticipant(input),
  });

/** @public */
export const reportConversationMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...messagesScopes.all(), 'report'],
    call: (input: DmReportInput) => api.reportConversation(input),
  });

/** @public */
export const spaceEventsQuery = (api: ApiClient, input: EventsBySpaceInput) =>
  defineQuery({
    queryKey: eventsScopes.bySpace(input),
    call: ({ signal }) => api.listSpaceEvents(input, signal),
  });

/** @public */
export const eventQuery = (api: ApiClient, input: EventRefInput) =>
  defineQuery({
    queryKey: eventsScopes.detail(input.eventId),
    call: ({ signal }) => api.getEvent(input, signal),
  });

/** @public */
export const upcomingEventsQuery = (api: ApiClient, input: MemberUpcomingEventsInput = {}) =>
  defineQuery({
    queryKey: eventsScopes.upcoming(input.limit),
    call: ({ signal }) => api.listUpcomingEvents(input, signal),
  });

/** @public */
export const eventIcsQuery = (api: ApiClient, input: EventRefInput) =>
  defineQuery({
    queryKey: eventsScopes.ics(input.eventId),
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.getEventIcs(input, signal),
  });

/** @public */
export const createEventMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...eventsScopes.all(), 'create'],
    call: (input: EventCreateInput) => api.createEvent(input),
  });

/** @public */
export const updateEventMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...eventsScopes.all(), 'update'],
    call: (input: EventUpdateInput) => api.updateEvent(input),
  });

/** @public */
export const deleteEventMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...eventsScopes.all(), 'delete'],
    call: (input: EventRefInput) => api.deleteEvent(input),
  });

/** @public */
export const rsvpEventMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...eventsScopes.all(), 'rsvp'],
    call: (input: EventRsvpInput) => api.rsvpEvent(input),
  });

export const tenantSecretsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantSecretsScopes.lists(),
    call: ({ signal }) => api.listTenantSecrets(signal),
  });

export const workspaceStorageSourceQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: [...tenantSecretsScopes.lists(), 'storage-source'],
    call: ({ signal }) => api.getWorkspaceStorageSource(signal),
  });

export const apiKeysQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: apiKeyScopes.lists(),
    call: ({ signal }) => api.listApiKeys(signal),
  });

export const apiKeyImportAuditQuery = (api: ApiClient, input: ApiKeyImportAuditQuery) =>
  defineQuery({
    queryKey: apiKeyScopes.audit(input),
    call: ({ signal }) => api.listApiKeyImportAudit(input, signal),
  });

export const createApiKeyMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...apiKeyScopes.all(), 'create'],
    call: (input: ApiKeyCreateInput) => api.createApiKey(input),
  });

export const revokeApiKeyMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...apiKeyScopes.all(), 'revoke'],
    call: (input: ApiKeyRevokeInput) => api.revokeApiKey(input),
  });

export const apiKeysInvalidates = () => ({ queryKey: apiKeyScopes.all() });

const changeProposalScopes = {
  all: () => ['change-proposals'] as const,
  lists: (input: ChangeProposalListQueryInput) => ['change-proposals', 'list', input] as const,
  pages: (input: Omit<ChangeProposalListQueryInput, 'cursor'>) => ['change-proposals', 'pages', input] as const,
  summary: () => ['change-proposals', 'summary'] as const,
  detail: (id: string) => ['change-proposals', 'detail', id] as const,
  group: (id: string) => ['change-proposals', 'group', id] as const,
};

export const changeProposalsQuery = (api: ApiClient, input: ChangeProposalListQueryInput = {}) =>
  defineQuery({
    queryKey: changeProposalScopes.lists(input),
    call: ({ signal }) => api.listChangeProposals(input, signal),
  });

export const changeProposalPagesQuery = (api: ApiClient, input: Omit<ChangeProposalListQueryInput, 'cursor'>) =>
  defineCursorQuery({
    queryKey: changeProposalScopes.pages(input),
    call: ({ signal, pageParam }) => api.listChangeProposals({
      ...input, ...(pageParam === undefined ? {} : { cursor: pageParam }),
    }, signal),
    nextCursor: (page) => page.hasMore ? page.nextCursor : null,
  });

export const changeProposalSummaryQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: changeProposalScopes.summary(),
    call: ({ signal }) => api.getChangeProposalSummary(signal),
  });

export const changeProposalQuery = (api: ApiClient, id: string) =>
  defineQuery({
    queryKey: changeProposalScopes.detail(id),
    call: ({ signal }) => api.getChangeProposal({ id }, signal),
  });

export const rejectChangeProposalMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...changeProposalScopes.all(), 'reject'],
    call: (input: { id: string } & ChangeProposalRejectInput) => api.rejectChangeProposal(input),
  });

export const approveChangeProposalMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...changeProposalScopes.all(), 'approve'],
    call: (input: { id: string }) => api.approveChangeProposal(input),
  });

export const changeProposalFileLinkQuery = (api: ApiClient, input: { id: string; fileId: string }) =>
  defineQuery({
    queryKey: [...changeProposalScopes.all(), 'file-link', input.id, input.fileId],
    staleTime: 0,
    gcTime: 0,
    call: ({ signal }) => api.getChangeProposalFileLink(input, signal),
  });

export const changeProposalGroupQuery = (api: ApiClient, id: string) =>
  defineQuery({
    queryKey: changeProposalScopes.group(id),
    call: ({ signal }) => api.getChangeProposalGroup({ id }, signal),
  });

export const rejectChangeProposalGroupMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...changeProposalScopes.all(), 'group', 'reject'],
    call: (input: { id: string } & ChangeProposalRejectInput) => api.rejectChangeProposalGroup(input),
  });

export const approveChangeProposalGroupMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...changeProposalScopes.all(), 'group', 'approve'],
    call: (input: { id: string } & ChangeProposalGroupApproveInput) => api.approveChangeProposalGroup(input),
  });

export const changeProposalsInvalidates = () => ({ queryKey: changeProposalScopes.all() });

export const approveChangeProposalInvalidates = () => [
  changeProposalsInvalidates(),
  { queryKey: productsScopes.all() },
  { queryKey: productPricesScopes.all() },
  { queryKey: productStockScopes.all() },
  { queryKey: productDownloadsScopes.all() },
  { queryKey: salesLinkScopes.all() },
  { queryKey: tenantSettingsScopes.all() },
  shipxSettingsInvalidates(),
  couponsInvalidates(),
  { queryKey: coursesScopes.lists() },
  modulesInvalidates(),
  lessonsInvalidates(),
  { queryKey: contentHistoryScopes.all() },
];

export const setTenantSecretMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'set'],
    call: (input: TenantSecretSetInput) => api.setTenantSecret(input),
  });

export const deleteTenantSecretMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'delete'],
    call: (input: TenantSecretDeleteInput) => api.deleteTenantSecret(input),
  });

export const deleteStripeSecretsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'delete-stripe'],
    call: async () => {
      const webhookSecret = await api.deleteTenantSecret({ key: 'stripe.webhookSecret' });
      if (!webhookSecret.ok) return webhookSecret;
      const restrictedKey = await api.deleteTenantSecret({ key: 'stripe.restrictedKey' });
      if (!restrictedKey.ok) return restrictedKey;
      const endpoint = await api.deleteTenantSecret({ key: 'stripe.webhookEndpointId' });
      if (!endpoint.ok && endpoint.error.code !== 'not_found') return endpoint;
      return endpoint.ok ? endpoint : restrictedKey;
    },
  });

export const testIntegrationMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'provider-test'],
    call: (input: IntegrationTestInput) => api.testIntegration(input),
  });

export const probeStorageMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'storage-probe'],
    call: (input: StorageProbeInput) => api.probeStorage(input),
  });

export const configureStorageMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'storage-configure'],
    call: (input: StorageConfigureInput) => api.configureStorage(input),
  });

export const configureStripeMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'configure-stripe'],
    call: (input: StripeConfigureInput) => api.configureStripe(input),
  });

export const testIfirmaConnectionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'ifirma-test'],
    call: () => api.testIfirmaConnection(),
  });

export const testKsefConnectionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'ksef-test'],
    call: () => api.testKsefConnection(),
  });

export const testKsefTestConnectionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'ksef-test-slot'],
    call: () => api.testKsefConnection('test'),
  });

export const bunnyVideosQuery = (api: ApiClient, input: { search?: string; page?: number } = {}) =>
  defineQuery({
    queryKey: bunnyScopes.videos(input.search ?? '', input.page ?? 1),
    call: ({ signal }) => api.listBunnyVideos(input, signal),
  });

export const testBunnyConnectionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'bunny-test'],
    call: () => api.testBunnyConnection(),
  });

export const tenantSecretsInvalidates = () => ({ queryKey: tenantSecretsScopes.lists() });

export const memberSettingsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantSettingsScopes.member(),
    call: ({ signal }) => api.getMemberSettings(signal),
  });

export const tenantSettingsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantSettingsScopes.all(),
    call: ({ signal }) => api.getTenantSettings(signal),
  });

export const tenantRoutingQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantRoutingScopes.all(),
    call: ({ signal }) => api.getTenantRouting(signal),
  });

export const tenantTeamQuery = (api: ApiClient) =>
  defineQuery({ queryKey: ['tenant-team'], call: ({ signal }) => api.listTenantTeam(signal) });

export const addTenantAdminMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: ['tenant-team', 'add'], call: (input: AddTenantAdminInput) => api.addTenantAdmin(input) });

export const removeTenantAdminMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: ['tenant-team', 'remove'], call: (input: RemoveTenantAdminInput) => api.removeTenantAdmin(input) });

export const tenantTeamInvalidates = () => ({ queryKey: ['tenant-team'] });

export const tenantRedirectsQuery = (api: ApiClient) => (query: TenantRedirectsQueryInput = {}) =>
  defineQuery({
    queryKey: tenantRedirectScopes.list(query),
    call: ({ signal }) => api.getTenantRedirects(query, signal),
  });

export const createTenantRedirectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRedirectScopes.all(), 'create'],
    call: (input: TenantRedirectCreateBody) => api.createTenantRedirect(input),
  });

export const updateTenantRedirectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRedirectScopes.all(), 'update'],
    call: (input: TenantRedirectUpdateBody) => api.updateTenantRedirect(input),
  });

export const deleteTenantRedirectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRedirectScopes.all(), 'delete'],
    call: (input: TenantRedirectDeleteBody) => api.deleteTenantRedirect(input),
  });

export const tenantRedirectsInvalidates = () => ({ queryKey: tenantRedirectScopes.all() });

export const updateTenantSettingsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSettingsScopes.all(), 'update'],
    call: (input: TenantSettingsUpdateInput) => api.updateTenantSettings(input),
  });

export const tenantSettingsInvalidates = () => ({ queryKey: tenantSettingsScopes.all() });

export const addTenantDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRoutingScopes.all(), 'add'],
    call: (input: TenantDomainInput) => api.addTenantDomain(input),
  });

export const checkTenantDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRoutingScopes.all(), 'check'],
    call: (input: TenantDomainInput) => api.checkTenantDomain(input),
  });

export const checkTenantDomainStorageCorsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRoutingScopes.all(), 'storage-cors-check'],
    call: (input: TenantDomainInput) => api.checkTenantDomainStorageCors(input),
  });

export const removeTenantDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantRoutingScopes.all(), 'remove'],
    call: (input: TenantDomainInput) => api.removeTenantDomain(input),
  });

export const tenantRoutingInvalidates = () => ({ queryKey: tenantRoutingScopes.all() });

export const surfaceAssignmentsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: surfaceAssignmentScopes.all(),
    call: ({ signal }) => api.getSurfaceAssignments(signal),
  });

export type SurfaceAssignmentStep = { role: SurfaceRole; domain: string | null };

const applySurfaceAssignmentStep = (api: ApiClient, step: SurfaceAssignmentStep) =>
  step.domain === null
    ? api.clearSurfaceAssignment({ role: step.role })
    : api.setSurfaceAssignment({ role: step.role, domain: step.domain });

export const applySurfaceAssignmentsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...surfaceAssignmentScopes.all(), 'apply'],
    call: async ([first, ...rest]: readonly [SurfaceAssignmentStep, ...SurfaceAssignmentStep[]]) => {
      let result = await applySurfaceAssignmentStep(api, first);
      for (const step of rest) {
        if (!result.ok) return result;
        result = await applySurfaceAssignmentStep(api, step);
      }
      return result;
    },
  });

export const surfaceAssignmentsInvalidates = () => ({ queryKey: surfaceAssignmentScopes.all() });

export const sendSupportMessageMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['support', 'message'],
    call: (input: SupportMessageInput) => api.sendSupportMessage(input),
  });

export const resetPlatformDataMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: ['platform', 'data-reset'],
    call: (input: PlatformDataResetInput) => api.resetPlatformData(input),
  });

export const onboardingQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: onboardingScopes.all(),
    call: ({ signal }) => api.getOnboarding(signal),
  });

export const dismissOnboardingMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...onboardingScopes.all(), 'dismiss'],
    call: () => api.dismissOnboarding(),
  });

export const onboardingInvalidates = () => ({ queryKey: onboardingScopes.all() });

export const tenantSetupReadinessQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantSetupScopes.all(),
    call: ({ signal }) => api.getTenantSetupReadiness(signal),
  });

/** Invalidation filters for the course tree editor (courses, modules, lessons). */
export const coursesInvalidates = () => ({ queryKey: coursesScopes.lists() });

export const contentHistoryInvalidates = () => ({ queryKey: contentHistoryScopes.all() });

export const modulesInvalidates = () => ({ queryKey: modulesScopes.all() });

export const lessonsInvalidates = () => ({ queryKey: lessonsScopes.all() });

export const lessonAttachmentsInvalidates = (lessonId: string) => ({
  queryKey: lessonsScopes.attachments(lessonId),
});

/** The invalidation filter product mutations apply after they settle. */
export const productsInvalidates = () => ({ queryKey: productsScopes.all() });

/** The invalidation filter a simulated purchase applies after it settles. */
export const myProductsInvalidates = () => ({ queryKey: myProductsScopes.all() });

/** Every surface that changes a member's progress or follow state refreshes the shell aggregate. */
export const memberNavigationInvalidates = () => ({ queryKey: memberNavigationScopes.all() });

/** Every surface that adds or removes a space post refreshes the aggregated home feed. */
export const memberHomeFeedInvalidates = () => ({ queryKey: memberHomeFeedScopes.all() });

export const membersInvalidates = () => ({ queryKey: membersScopes.all() });

export const startImpersonationMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'impersonate-start'],
    call: (input: ImpersonationStartRequest) => api.startImpersonation(input),
  });

export const stopImpersonationMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'impersonate-stop'],
    call: () => api.stopImpersonation(),
  });

export const tenantAuditEventsQuery = (api: ApiClient, input: TenantAuditEventsQueryInput) =>
  defineQuery({
    queryKey: membersScopes.auditEvents(input),
    call: ({ signal }) => api.tenantAuditEvents(input, signal),
  });

export const setMemberBannedMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'ban'],
    call: (input: MemberBanInput) => api.setMemberBanned(input),
  });

export const changeMemberEmailMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'email-change'],
    call: (input: MemberEmailReassignmentInput) => api.changeMemberEmail(input),
  });

export const transferMemberAccessMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'access-transfer'],
    call: (input: MemberEmailReassignmentInput) => api.transferMemberAccess(input),
  });

export const memberGrantsInvalidates = (memberId: string) => ({ queryKey: membersScopes.grants(memberId) });

export const memberLearningSummaryInvalidates = (memberId: string) => ({
  queryKey: membersScopes.learningSummary(memberId),
});

/** Invalidation filter progress mutations apply to refresh a course's tree. */
export const studentCourseInvalidates = () => ({ queryKey: studentScopes.all() });

export const studentProgressInvalidates = (courseId: string) => ({
  queryKey: studentScopes.progress(courseId),
});

export const notificationsInvalidates = () => ({ queryKey: notificationScopes.all() });

/** @public */
export const messagesInvalidates = () => ({ queryKey: messagesScopes.all() });

/** @public */
export const eventsInvalidates = () => ({ queryKey: eventsScopes.all() });

export const discussionInvalidates = () => ({ queryKey: discussionScopes.all() });

/**
 * Auth side effects are mutation descriptors over `AuthClientPort` like any
 * other action — never hand-rolled pending/error state around a port call.
 */
export const signUpMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-up'],
    call: (input: Parameters<AuthClientPort['signUp']>[0]) => auth.signUp(input),
  });

export const signInMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-in'],
    call: (input: { email: string; password: string }) => auth.signIn(input),
  });

export const requestMagicLinkMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'magic-link'],
    call: (input: { email: string; callbackURL: string; language?: string }) => auth.requestMagicLink(input),
  });

export const sendVerificationEmailMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'send-verification-email'],
    call: (input: Parameters<AuthClientPort['sendVerificationEmail']>[0]) =>
      auth.sendVerificationEmail(input),
  });

export const requestPasswordResetMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'request-password-reset'],
    call: (input: Parameters<AuthClientPort['requestPasswordReset']>[0]) => auth.requestPasswordReset(input),
  });

export const resetPasswordMutation = (auth: AuthClientPort): MutationDescriptor<AuthSessionResult, { token: string; newPassword: string }> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'reset-password'],
    call: (input: { token: string; newPassword: string }) => auth.resetPassword(input),
  });

export const changePasswordMutation = (
  auth: AuthClientPort,
): MutationDescriptor<void, {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions: boolean;
}> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'change-password'],
    call: (input) => auth.changePassword(input),
  });

export const verifyPasswordMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'verify-password'],
    call: (input: { password: string }) => auth.verifyPassword(input.password),
  });

export const signOutMutation = (auth: AuthClientPort): MutationDescriptor<void, void> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-out'],
    call: () => auth.signOut(),
  });

export const registerPasskeyMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'register-passkey'],
    call: (input: { name: string; password: string }) => auth.registerPasskey(input),
  });

export const passkeysQuery = (auth: AuthClientPort) =>
  defineQuery({
    queryKey: [...authScopes.all(), 'passkeys'],
    call: () => auth.listPasskeys(),
  });

export const passkeysInvalidates = () => ({ queryKey: [...authScopes.all(), 'passkeys'] });

export const removePasskeyMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'remove-passkey'],
    call: (input: { id: string; password: string }) => auth.removePasskey(input),
  });

export const signInWithPasskeyMutation = (auth: AuthClientPort): MutationDescriptor<AuthSessionResult, { autoFill?: boolean } | undefined> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-in-passkey'],
    call: (input: { autoFill?: boolean } | undefined) => auth.signInWithPasskey(input ?? undefined),
  });

export const enableTwoFactorMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'enable-two-factor'],
    call: (input: { password: string }) => auth.enableTwoFactor(input.password),
  });

export const verifyTotpMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'verify-totp'],
    call: (input: { code: string }) => auth.verifyTotp(input.code),
  });

export const verifyBackupCodeMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'verify-backup-code'],
    call: (input: { code: string }) => auth.verifyBackupCode(input.code),
  });

export const disableTwoFactorMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'disable-two-factor'],
    call: (input: { password: string }) => auth.disableTwoFactor(input.password),
  });

export const regenerateBackupCodesMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'regenerate-backup-codes'],
    call: (input: { password: string }) => auth.regenerateBackupCodes(input.password),
  });

export const signInWithGoogleMutation = (
  auth: AuthClientPort,
): MutationDescriptor<void, { callbackURL: string }> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-in-google'],
    call: (input) => auth.signInWithGoogle(input),
  });

export const promptGoogleOneTapMutation = (
  auth: AuthClientPort,
): MutationDescriptor<void, { clientId: string; callbackURL: string }> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'google', 'one-tap'],
    call: (input: { clientId: string; callbackURL: string }) => auth.promptGoogleOneTap(input),
  });

export const marketingDirectoryActions = (api: ApiClient) => ({
  signupForms: (tenantId: string) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'signup-forms'] as const, call: ({ signal }) => api.listMarketingSignupForms({}, signal) }),
  createSignupForm: defineMutation({ mutationKey: ['marketing', 'directory', 'createSignupForm'], call: (input: Parameters<ApiClient['createMarketingSignupForm']>[0]) => api.createMarketingSignupForm(input) }),
  updateSignupForm: defineMutation({ mutationKey: ['marketing', 'directory', 'updateSignupForm'], call: (input: Parameters<ApiClient['updateMarketingSignupForm']>[0]) => api.updateMarketingSignupForm(input) }),
  contactSends: (tenantId: string, memberId: string | null, input: EmailSendsQueryInput) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'contact-sends', memberId, input] as const, call: ({ signal }) => api.listEmailSends(input, signal) }),
  contacts: (tenantId: string, input: Parameters<ApiClient['listMarketingContacts']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'contacts', input] as const, call: ({ signal }) => api.listMarketingContacts(input, undefined, signal) }),
  contact: (tenantId: string, input: Parameters<ApiClient['getMarketingContact']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'contact', input] as const, call: ({ signal }) => api.getMarketingContact(input, undefined, signal) }),
  lists: (tenantId: string, input: Parameters<ApiClient['listMarketingLists']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'lists', input] as const, call: ({ signal }) => api.listMarketingLists(input, undefined, signal) }),
  list: (tenantId: string, input: Parameters<ApiClient['getMarketingList']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'list', input] as const, call: ({ signal }) => api.getMarketingList(input, undefined, signal) }),
  listContacts: (tenantId: string, input: Parameters<ApiClient['getMarketingListContacts']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'listContacts', input] as const, call: ({ signal }) => api.getMarketingListContacts(input, undefined, signal) }),
  import: (tenantId: string, input: Parameters<ApiClient['getMarketingContactImport']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'import', input] as const, call: ({ signal }) => api.getMarketingContactImport(input, undefined, signal) }),
  importRows: (tenantId: string, input: Parameters<ApiClient['getMarketingContactImportRows']>[0]) => defineQuery({ queryKey: ['marketing', 'directory', tenantId, 'importRows', input] as const, call: ({ signal }) => api.getMarketingContactImportRows(input, undefined, signal) }),
  listOptions: (tenantId: string) => defineCursorQuery({ queryKey: ['marketing', 'directory', tenantId, 'list-options'] as const, call: ({ signal, pageParam }) => api.listMarketingLists({ limit: 100, ...(pageParam === undefined ? {} : { cursor: pageParam }) }, undefined, signal), nextCursor: (page) => page.nextCursor }),
  upsertMarketingContact: defineMutation({ mutationKey: ['marketing', 'directory', 'upsertMarketingContact'], call: (input: Parameters<ApiClient['upsertMarketingContact']>[0]) => api.upsertMarketingContact(input) }),
  updateMarketingContact: defineMutation({ mutationKey: ['marketing', 'directory', 'updateMarketingContact'], call: (input: Parameters<ApiClient['updateMarketingContact']>[0]) => api.updateMarketingContact(input) }),
  archiveMarketingContact: defineMutation({ mutationKey: ['marketing', 'directory', 'archiveMarketingContact'], call: (input: Parameters<ApiClient['archiveMarketingContact']>[0]) => api.archiveMarketingContact(input) }),
  restoreMarketingContact: defineMutation({ mutationKey: ['marketing', 'directory', 'restoreMarketingContact'], call: (input: Parameters<ApiClient['restoreMarketingContact']>[0]) => api.restoreMarketingContact(input) }),
  createMarketingList: defineMutation({ mutationKey: ['marketing', 'directory', 'createMarketingList'], call: (input: Parameters<ApiClient['createMarketingList']>[0]) => api.createMarketingList(input) }),
  updateMarketingList: defineMutation({ mutationKey: ['marketing', 'directory', 'updateMarketingList'], call: (input: Parameters<ApiClient['updateMarketingList']>[0]) => api.updateMarketingList(input) }),
  archiveMarketingList: defineMutation({ mutationKey: ['marketing', 'directory', 'archiveMarketingList'], call: (input: Parameters<ApiClient['archiveMarketingList']>[0]) => api.archiveMarketingList(input) }),
  addMarketingListContacts: defineMutation({ mutationKey: ['marketing', 'directory', 'addMarketingListContacts'], call: (input: Parameters<ApiClient['addMarketingListContacts']>[0]) => api.addMarketingListContacts(input) }),
  removeMarketingListContacts: defineMutation({ mutationKey: ['marketing', 'directory', 'removeMarketingListContacts'], call: (input: Parameters<ApiClient['removeMarketingListContacts']>[0]) => api.removeMarketingListContacts(input) }),
  previewMarketingList: defineMutation({ mutationKey: ['marketing', 'directory', 'previewMarketingList'], call: (input: Parameters<ApiClient['previewMarketingList']>[0]) => api.previewMarketingList(input) }),
  uploadMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'uploadMarketingContactImport'], call: (input: Parameters<ApiClient['uploadMarketingContactImport']>[0]) => api.uploadMarketingContactImport(input) }),
  previewMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'previewMarketingContactImport'], call: (input: Parameters<ApiClient['previewMarketingContactImport']>[0]) => api.previewMarketingContactImport(input) }),
  validateMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'validateMarketingContactImport'], call: (input: Parameters<ApiClient['validateMarketingContactImport']>[0]) => api.validateMarketingContactImport(input) }),
  commitMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'commitMarketingContactImport'], call: (input: Parameters<ApiClient['commitMarketingContactImport']>[0]) => api.commitMarketingContactImport(input) }),
  retryMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'retryMarketingContactImport'], call: (input: Parameters<ApiClient['retryMarketingContactImport']>[0]) => api.retryMarketingContactImport(input) }),
  cancelMarketingContactImport: defineMutation({ mutationKey: ['marketing', 'directory', 'cancelMarketingContactImport'], call: (input: Parameters<ApiClient['cancelMarketingContactImport']>[0]) => api.cancelMarketingContactImport(input) }),
  invalidates: (tenantId: string) => ({ queryKey: ['marketing', 'directory', tenantId] as const }),
});

export const adoptStripeSubscriptionMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'adopt-subscription'],
    call: (input: AdoptStripeSubscriptionInput) => api.adoptStripeSubscription(input),
  });

export const telemetryStoreQuery = (api: ApiClient) => defineQuery({
  queryKey: ['telemetry-store'], call: ({ signal }) => api.telemetryStore(signal),
});
export const connectTelemetryMutation = (api: ApiClient) => defineMutation({
  mutationKey: ['telemetry-store', 'connect'], call: (input: { connectionString: string; region: string }) => api.connectTelemetry(input),
});
export const probeTelemetryMutation = (api: ApiClient) => defineMutation({
  mutationKey: ['telemetry-store', 'probe'], call: () => api.probeTelemetry(),
});
export const disconnectTelemetryMutation = (api: ApiClient) => defineMutation({
  mutationKey: ['telemetry-store', 'disconnect'], call: () => api.disconnectTelemetry(),
});

export const telemetryStoreInvalidates = () => ({ queryKey: ['telemetry-store'] });

export const downloadCopiesQuery = (api: ApiClient, query: Parameters<ApiClient['listDownloadCopies']>[0]) =>
  defineCursorQuery({
    queryKey: ['download-copies', query] as const,
    call: ({ signal, pageParam }) => api.listDownloadCopies({
      ...query, ...(pageParam === undefined ? {} : { cursor: pageParam }),
    }, signal),
    nextCursor: (page) => {
      const last = page.copies.at(-1);
      return page.copies.length === DOWNLOAD_COPY_PAGE_SIZE && last !== undefined
        ? `${last.createdAt}~${encodeURIComponent(last.id).replaceAll('~', '%7E')}` : null;
    },
  });

export const surveyActions = (api: ApiClient) => ({
  list: (tenantId: string) => defineQuery({ queryKey: ['surveys', tenantId] as const, call: ({ signal }) => api.listSurveys({}, signal) }),
  publicSurvey: (slug: string) => defineQuery({ queryKey: ['surveys', 'public', slug] as const, call: ({ signal }) => api.getPublicSurvey({ slug }, signal) }),
  results: (tenantId: string, input: Parameters<ApiClient['getSurveyResults']>[0]) => defineQuery({ queryKey: ['surveys', tenantId, 'results', input] as const, call: ({ signal }) => api.getSurveyResults(input, signal) }),
  create: defineMutation({ mutationKey: ['surveys', 'create'], call: (input: Parameters<ApiClient['createSurvey']>[0]) => api.createSurvey(input) }),
  update: defineMutation({ mutationKey: ['surveys', 'update'], call: (input: Parameters<ApiClient['updateSurvey']>[0]) => api.updateSurvey(input) }),
  remove: defineMutation({ mutationKey: ['surveys', 'remove'], call: (input: Parameters<ApiClient['deleteSurvey']>[0]) => api.deleteSurvey(input) }),
  submit: defineMutation({ mutationKey: ['surveys', 'submit'], call: (input: Parameters<ApiClient['submitSurvey']>[0]) => api.submitSurvey(input) }),
  export: (tenantId: string, input: Parameters<ApiClient['exportSurveyResponses']>[0]) => defineQuery({ queryKey: ['surveys', tenantId, 'export', input] as const, call: ({ signal }) => api.exportSurveyResponses(input, signal) }),
  preview: defineMutation({ mutationKey: ['surveys', 'preview'], call: (input: Parameters<ApiClient['previewSurveyEnding']>[0]) => api.previewSurveyEnding(input) }),
  invalidates: (tenantId: string) => ({ queryKey: ['surveys', tenantId] as const }),
});

interface ListLayoutScope {
  tenantId: string;
  userId: string | undefined;
  listId: ListLayoutId;
}

export const listLayoutActions = (api: ApiClient, { tenantId, userId, listId }: ListLayoutScope) => {
  const queryKey = ['list-layouts', tenantId, userId, listId] as const;
  const invalidates = { queryKey };
  if (userId === undefined) return { get: { queryKey, queryFn: skipToken } as const, write: null, invalidates };
  const input = { listId, expectedUserId: userId };
  return {
    get: defineQuery({ queryKey, call: ({ signal }) => api.getListLayout(input, signal) }),
    write: {
      save: async (layout: ListLayout) => unwrap(await api.saveListLayout({ ...input, layout })),
      reset: async () => unwrap(await api.resetListLayout(input)),
    },
    invalidates,
  };
};

export const probeStripePermissionsMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantSecretsScopes.all(), 'stripe-probe-permissions'],
    call: (input: StripeProbePermissionsInput) => api.probeStripePermissions(input),
  });
