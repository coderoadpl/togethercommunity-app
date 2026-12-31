import type { OrderVatDecisionRepository } from './cross-border-ports.js';
import type { CancellationProviderOutcome, CancellationTiming } from '../domain/subscription-cancellation.js';
import type { SubscriptionCancellationProvider } from './subscription-cancellation-ports.js';
import type { EmailSendError, EmailSendFailure } from '../domain/email-send-failure.js';
import type { ErasureBackfillCursor, ErasureBackfillEventPosition } from '../domain/erasure-backfill.js';
import type { MarketingSesCorrelation } from '../domain/marketing-sns-erasure.js';
import type { SesSendFailure } from '../domain/marketing-ses-outcome.js';
import type { EmailTransportBundle, EmailTransportKey, EmailTransportSource, EmailTransportStatus } from '../domain/workspace-email-source.js';
import type { InvoicingSecretKey, InvoicingSource } from '../domain/workspace-invoicing-source.js';
import type { ShipxCourierSendingMethod, ShipxEnvironment, ShipxLockerSendingMethod, ShipxSender } from '../domain/shipx.js';
import type { ShippingSourceChoice } from '../domain/workspace-shipping-source.js';
import type { FurgonetkaSourceChoice } from '../domain/workspace-furgonetka-source.js';

import type {
  FreeCheckoutEvent,
  FreeCheckoutFulfilment,
  FreeCheckoutFulfilmentStatus,
  OrganizationStripeEndpoint,
  PaymentSourceChoice,
  PurchaseSmokeReceipt,
  StorageListInput,
  StorageListPage,
  StorageReferenceInventory,
  TenantTeamMember,
  TenantTeamOrganization,
  LessonEdition, LessonEditionInput,
  AccessItemIds,
  ActivitySummary,
  ActivitySummaryQuery,
  AppError,
  Chapter,
  Course,
  CourseGroupConflict,
  CourseLesson,
  CourseLessonOutline,
  LessonAttachment,
  LessonPlacingCourse,
  CourseModule,
  DmBlockDirections,
  DmConversation,
  DmConversationState,
  DmMessage,
  DmReport,
  DmReportStatus,
  EntityHistoryEntry,
  EntityKind,
  EmailBranding,
  EmailMessage,
  EmailLayout,
  EmailEvent,
  EmailEventMailKind,
  EmailIntegrationTransport,
  EmailReputationCounts,
  EmailSendListQuery,
  EmailSendPersonContext,
  EmailSendProjection,
  TransactionalEmailTransport,
  EmailOutboxPayload,
  RedactedAuthEmailKind,
  Member,
  MemberBanEvent,
  MemberBlock,
  MemberEvent,
  MemberTimelineSourceEvent,
  MemberGrant,
  MemberCourseProgress,
  MemberSubscription,
  MemberErasureRequest,
  MemberErasureRequestEvent,
  MemberErasureRequestStatus,
  MemberErasureRequestWithMember,
  MemberWithProductIds,
  Membership,
  Order,
  OrderListItem,
  PaidWithoutGrantRow,
  OrderStatus,
  PlatformAuditEvent,
  PriceKind,
  Product,
  ProductDownloadAsset,
  ProductGrant,
  ProductPrice,
  ProcessedPaymentEvent,
  PaymentEventRejection,
  PaymentRefundCoverage,
  Result,
  StaffRole,
  StreamVideo,
  Notification,
  NotificationFanoutJob,
  NotificationFanoutStatus,
  Post,
  PostContextKind,
  PostReport,
  PostReportEvent,
  PostReportStatus,
  ProviderDiagnostic,
  ReactionEmoji,
  ReactionSummary,
  Space,
  SpaceEvent,
  SpaceEventChange,
  SpaceEventRsvp,
  SpaceEventRsvpStatus,
  SpaceStats,
  OrganizationStorageLocation,
  ResolvedStorageConfiguration,
  StorageCorsCacheEntry,
  WorkspaceStorageSource,
  StorageCorsProbeResult,
  Organization,
  OrganizationAuditEvent,
  OrganizationMember,
  OrganizationMemberAccount,
  OrganizationRole,
  OrganizationSecret,
  OrganizationSecretKey,
  OrganizationSettings,
  OrganizationUpdate,
  OrganizationWorkspace,
  ConfigGroup,
  TenantConfigSource,
  Tenant,
  TenantApiKey,
  TenantDomain,
  TenantDomainEventKind,
  TenantDomainProvider,
  TenantRedirect,
  TenantRedirectListQuery,
  TenantRedirectPage,
  DnsRecord,
  DomainDnsRecord,
  TenantSecret,
  TenantSecretKey,
  ShippingRate,
  TenantSettings,
  TermsConsent,
  AutomationIdempotencyKey,
  Campaign,
  CampaignEngagementStats,
  CampaignResults,
  CampaignSend,
  MarketingMessageDto,
  CheckoutConsentCapture,
  CheckoutBranding,
  Coupon,
  CouponOption,
  CouponCheckoutSession,
  CouponEvent,
  CouponRedemptionEvent,
  CouponRedemption,
  CouponStatsCursor,
  CouponStatsItem,
  ConsentDefinition,
  ConsentDefinitionVersion,
  ConsentConfirmationToken,
  MarketingConsent,
  Suppression,
  SchedulerRun,
  SchedulerRunListQuery,
  SchedulerRunTenant,
  SchedulerRunTenantItem,
  SchedulerRunTenantSummary,
  SchedulerRunTotals,
  SnsWebhookDelivery,
  TenantSesSettings,
  TenantDocument,
  TenantDocumentVersion,
  UnsubscribeToken,
  BillingData,
  Invoice,
  InvoiceEvent,
  InvoiceVatTreatment,
  InvoicePosition,
  ImpersonationSession,
  TenantAuditEventInput,
  ApplicationKey,
  ApplicationKeyPageQuery,
  ShopManagementKey,
  ShopManagementKeyEvent,
  ShopManagementKeyEventPage,
  SignInClientPage,
  SignInClientPublic,
  ChangeProposal,
  ChangeProposalCap,
  ChangeProposalCountCap,
  ChangeProposalImageCap,
  ChangeProposalListStatus,
  ChangeProposalEvent,
  ChangeProposalGroup,
  ChangeProposalStoredTarget,
  ChangeProposalTargetCourse,
  ChangeProposalTargetPrice,
  ChangeProposalTerminalStatus,
  ProposalImagePublication,
  ProposalImageReference,
  QuarantinedImageAsset,
  QuarantinedImageUpload,
  SalesLink,
  TenantAuditEventListQuery,
  TenantAuditEventPage,
  ImportAuditEvent,
  ImportContentKind,
  ImportAuditResourceType,
  FiscalArtifact,
  KsefEnvironment,
  KsefStatus,
  Language,
  ListStripeSubscriptionsInput,
  MemberActivity,
  MemberActivityQuery,
  StripeSubscriptionListEntry,
  StripeSubscriptionSnapshot,
  StripeMode,
  StripePermissionCheck,
  ProviderRefund,
  OrderRefundJob,
  ClaimedOrderRefundJob,
  ClaimedRefundJob,
  OrderStaffRefund,
  WipedTable,
  CollectedShipping,
  FulfilmentStatus,
  ListLayout,
  ListLayoutId,
  OrderBillingFilter,
  OrderInvoiceRequestedFilter,
  OrderInvoiceFilter,
  OrderSortDirection,
  OrderSortField,
} from '#core/domain/index.js';
import type { ChangeProposalProductFiles, KeyDownloadAttachRepository } from './key-download-ports.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { SurfaceAssignmentRepository } from './surface-assignment-ports.js';
import type { ProductDraftRepository } from './product-draft-ports.js';
import type { ShipxSenderStore } from './shipx-sender-ports.js';
import type { CheckoutSnapshotRepository } from './checkout-snapshot-ports.js';
import type { StockRepository } from './stock-ports.js';

/**
 * Ports: interfaces the core depends on, implemented in `adapters/`.
 * The core never knows which database, auth provider or platform sits behind them.
 */

export interface AppErrorTelemetry {
  recordAppError(error: AppError): void;
}

/**
 * A previous-state snapshot to write into `entity_versions` in the SAME
 * transaction as the mutation that supersedes it. Passed to write-through
 * repository methods so backward compatibility is captured atomically.
 */
export interface EntityVersionRecord {
  id: string;
  entityKind: EntityKind;
  entityId: string;
  schemaVersion: number;
  payload: unknown;
  createdAt: string;
  createdBy: string | null;
}

/** A stored row, carrying its 1-based position among the entity's versions. */
export interface StoredEntityVersion extends EntityVersionRecord {
  ordinal: number;
  edition?: LessonEdition | null;
}

export interface EntityVersionRepository {
  list(
    tenantId: string,
    query: { entityKind: EntityKind; entityId: string; limit: number; offset?: number },
  ): Promise<EntityHistoryEntry[]>;
  findById(tenantId: string, id: string): Promise<StoredEntityVersion | null>;
}

export interface UserDisplayReader {
  findDisplayNames(tenantId: string, userIds: string[]): Promise<Map<string, string>>;
}

export interface AvatarSourceReader {
  listAvatarSources(
    tenantId: string,
    userIds: string[],
  ): Promise<Array<{ userId: string; image: string | null }>>;
}

export interface AccountAvatarRepository {
  findState(tenantId: string, userId: string): Promise<{ image: string | null; canImport: boolean; bannedAt: string | null } | null>;
  setAvatar(tenantId: string, userId: string, image: string): Promise<void>;
  setAvatarIfMissing(tenantId: string, userId: string, image: string): Promise<boolean>;
  removeAvatar(tenantId: string, userId: string): Promise<void>;
}

export interface MemberTenantListing {
  id: string;
  slug: string;
  name: string;
  staffRole: null;
  memberId: string;
  displayName: string | null;
  banned: boolean;
  dmOptOut: boolean;
  language: Language | null;
  videoAutoplay: boolean | null;
}

export interface AccountAvatarTenantReader {
  listTenantIdsForUser(userId: string): Promise<MemberTenantListing[]>;
}

export interface AvatarImageProcessor {
  processStored(input: {
    configuration: ResolvedStorageConfiguration;
    sourceKey: string;
    targetKey: string;
  }): Promise<Result<void, AppError>>;
  importRemote(input: {
    configuration: ResolvedStorageConfiguration;
    sourceUrl: string;
    targetKey: string;
  }): Promise<Result<void, AppError>>;
}

interface ProductAccessWriteOptions {
  archivedCourses?: 'refuse' | 'write';
}

type LockedProductVersion = (current: Product) => Result<EntityVersionRecord, AppError>;

/** Keeps only courses the stored list already names, so the write neither locks them nor refuses archived ones; `null` leaves the list alone. */
type NarrowProductAccess = (current: Product) => Product['accessItems'] | null;

export interface ProductRepository {
  listByTenant(tenantId: string): Promise<Product[]>;
  listPublishedByTenant(tenantId: string): Promise<Product[]>;
  findById(tenantId: string, id: string): Promise<Product | null>;
  create(tenantId: string, product: Product, options?: ProductAccessWriteOptions): Promise<'created' | 'slug_taken' | 'course_unavailable'>;
  updateAccessItems(
    tenantId: string,
    id: string,
    accessItems: Product['accessItems'] | NarrowProductAccess | null,
    version?: LockedProductVersion,
    checkoutConsentDefinitionIds?: string[],
    options?: ProductAccessWriteOptions,
  ): Promise<Result<Product, AppError> | null | 'course_unavailable' | 'busy'>;
  setPublished(tenantId: string, id: string, published: boolean): Promise<void>;
  bumpContentVersion(tenantId: string): Promise<void>;
}

export interface ProductBatchReader {
  findByIds(tenantId: string, ids: string[]): Promise<Product[]>;
}

export type ProductMetadataUpdate = Omit<Product, 'salesChannel'> & Partial<Pick<Product, 'salesChannel'>>;

export interface ProductMetadataDecision {
  product: ProductMetadataUpdate;
  version: EntityVersionRecord;
}

export interface ProductMetadataRepository {
  update(
    tenantId: string,
    id: string,
    decide: (current: Product) => Result<ProductMetadataDecision, AppError>,
  ): Promise<Result<Product, AppError> | null>;
}

export interface ProductPublicationState {
  product: Product;
  activePrices: ProductPrice[];
  readyDownloads: ProductDownloadAsset[];
  spaces: Space[];
}

export interface ProductPublicationRepository {
  publish(
    tenantId: string,
    id: string,
    decide: (current: ProductPublicationState) => Result<'publish' | 'keep', AppError>,
  ): Promise<Result<{ product: Product; changed: boolean }, AppError> | null>;
}

export interface CourseRepository {
  list(tenantId: string): Promise<Course[]>;
  findById(tenantId: string, id: string): Promise<Course | null>;
  findByIds(tenantId: string, ids: string[]): Promise<Course[]>;
  create(tenantId: string, course: Course): Promise<void>;
  delete(tenantId: string, id: string): Promise<boolean>;
}

interface CourseStoredRenameState {
  name: string;
  publiclyVisible: boolean;
  archived: boolean;
}

export interface CourseRenameRepository {
  rename(tenantId: string, courseId: string, name: string, version: EntityVersionRecord): Promise<Course | null>;
  /** The name exactly as stored, untrimmed, so a rename's stale check sees a change of surrounding whitespace too. */
  findStoredRenameState(tenantId: string, courseId: string): Promise<CourseStoredRenameState | null>;
}

export interface CourseDescriptionRepository {
  setDescription(tenantId: string, courseId: string, description: string, version: EntityVersionRecord): Promise<Course | null>;
}

export interface CourseStoredReachState {
  name: string;
  publiclyVisible: boolean;
  archived: boolean;
  salesUrl: string | null;
}

export type CoursePlacementFacts =
  | { kind: 'too_large' }
  | {
    kind: 'read';
    placedModuleIds: string[];
    previewLessonIds: string[];
    previewsOpenElsewhere: string[];
  };

export interface CourseReachChanges {
  name?: string;
  publiclyVisible?: boolean;
  salesUrl?: string | null;
}

export interface CourseReachRepository {
  /** The columns exactly as stored, so a comparison sees every change and an untouched value is never rewritten. */
  findStoredReachState(tenantId: string, courseId: string): Promise<CourseStoredReachState | null>;
  lockPlacement(tenantId: string, courseId: string, limits: { placedModules: number; lessonPlacements: number }): Promise<CoursePlacementFacts>;
  patchReach(tenantId: string, courseId: string, changes: CourseReachChanges, version: EntityVersionRecord): Promise<Course | null>;
}

interface CourseStructureLessonShell {
  id: string;
  name: string;
  isPreview: boolean;
  contentBlocks: number;
}

interface CourseStructureModuleShell {
  title: string;
  prefix: string | null;
  courseIds: string[];
  chapters: Chapter[];
}

export interface CourseStructureRepository {
  lessonShells(tenantId: string, lessonIds: readonly string[]): Promise<CourseStructureLessonShell[]>;
  createLesson(tenantId: string, lesson: CourseLesson): Promise<void>;
  moduleShell(tenantId: string, moduleId: string): Promise<CourseStructureModuleShell | null>;
  storedModuleOrder(tenantId: string, courseId: string): Promise<string[] | null>;
  /** The course row is written first so that a missing course leaves no module row behind and answers false. */
  insertModuleInCourse(tenantId: string, courseId: string, module: CourseModule): Promise<boolean>;
  /** A transaction of its own would break the caller's rollback guarantee. */
  renameLesson(tenantId: string, lessonId: string, name: string, version: EntityVersionRecord): Promise<boolean>;
  renameModule(tenantId: string, moduleId: string, changes: Pick<CourseModuleFieldChanges, 'title' | 'prefix'>, version: EntityVersionRecord): Promise<boolean>;
  /** Locks the lesson row and returns its contents as stored, because parsing a lesson rewrites embed addresses. */
  lessonContentForProposal(tenantId: string, lessonId: string): Promise<StoredLessonContent | null>;
  replaceLessonContents(tenantId: string, lessonId: string, contents: readonly Record<string, unknown>[], version: EntityVersionRecord): Promise<boolean>;
  lessonDurationForProposal(tenantId: string, lessonId: string): Promise<{ durationMinutes: number | null } | null>;
  setLessonDuration(tenantId: string, lessonId: string, durationMinutes: number | null, version: EntityVersionRecord): Promise<boolean>;
  /** Read without a lock, so a caller locks what it returns before relying on it. */
  lessonPlacement(tenantId: string, lessonId: string): Promise<LessonPlacementIds>;
  /** Reads the placement in one statement, so the modules it names are the ones behind the courses it names. */
  lessonPreviewForProposal(tenantId: string, lessonId: string): Promise<{ isPreview: boolean; placingCourses: LessonPlacingCourse[]; placingModuleIds: string[] } | null>;
  setLessonPreview(tenantId: string, lessonId: string, isPreview: boolean, version: EntityVersionRecord): Promise<boolean>;
}

export interface LessonPlacementIds {
  courseIds: readonly string[];
  moduleIds: readonly string[];
}

interface StoredLessonContent {
  contents: Record<string, unknown>[];
  isPreview: boolean;
  publicCourseIds: string[];
}

export interface CourseArchiveRepository {
  setArchived(
    tenantId: string,
    courseId: string,
    archivedAt: string | null,
    version: EntityVersionRecord,
  ): Promise<
    | { kind: 'saved'; course: Course }
    | { kind: 'not_found' }
    | { kind: 'referenced'; productTitles: string[] }
  >;
}

export interface CourseFieldChanges {
  name?: string;
  description?: string;
  imageUrl?: string | null;
  salesUrl?: string | null;
  moduleOrder?: string[];
  publiclyVisible?: boolean;
}

export interface CourseModuleFieldChanges {
  courseIds?: string[];
  title?: string;
  prefix?: string | null;
  chapters?: CourseModule['chapters'];
}

export interface CourseLessonFieldChanges {
  name?: string;
  isPreview?: boolean;
  contents?: CourseLesson['contents'];
  durationMinutes?: number | null;
}

interface CourseWriteCourses {
  list(tenantId: string): Promise<Course[]>;
  updateFields(tenantId: string, courseId: string, changes: CourseFieldChanges, version?: EntityVersionRecord): Promise<Course | null>;
  setArchived: CourseArchiveRepository['setArchived'];
}

interface CourseWriteModules {
  list(tenantId: string): Promise<CourseModule[]>;
  updateFields(tenantId: string, moduleId: string, changes: CourseModuleFieldChanges, version?: EntityVersionRecord): Promise<CourseModule | null>;
}

interface CourseWriteLessons {
  findByIds: CourseLessonRepository['findByIds'];
  updateFields(tenantId: string, lessonId: string, changes: CourseLessonFieldChanges, version?: EntityVersionRecord): Promise<CourseLesson | null>;
}

export interface CourseWriteRepositories {
  courses: CourseWriteCourses;
  modules: CourseWriteModules;
  lessons: CourseWriteLessons;
  products: Pick<ProductRepository, 'bumpContentVersion'>;
}

interface CourseWriteLocks {
  course: Course | null;
  module: CourseModule | null;
  lesson: CourseLesson | null;
}

export interface CourseWriteTransaction {
  run<T>(
    tenantId: string,
    targets: { courseId?: string; moduleId?: string; lessonId?: string },
    operation: (locked: CourseWriteLocks, repositories: CourseWriteRepositories) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>>;
  runUnlessBusy<T>(
    tenantId: string,
    targets: { courseId?: string; moduleId?: string; lessonId?: string },
    operation: (locked: CourseWriteLocks, repositories: CourseWriteRepositories) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError> | 'busy'>;
}

export interface CourseModuleRepository {
  list(tenantId: string): Promise<CourseModule[]>;
  findById(tenantId: string, id: string): Promise<CourseModule | null>;
  findByIds(tenantId: string, ids: string[]): Promise<CourseModule[]>;
  create(tenantId: string, module: CourseModule): Promise<void>;
  delete(tenantId: string, id: string): Promise<boolean>;
}

export interface CourseLessonRepository {
  list(tenantId: string): Promise<CourseLesson[]>;
  listOutlines(tenantId: string): Promise<CourseLessonOutline[]>;
  listPreviews(tenantId: string): Promise<CourseLessonPreview[]>;
  findById(tenantId: string, id: string): Promise<CourseLesson | null>;
  findByIds(tenantId: string, ids: string[]): Promise<CourseLesson[]>;
  create(tenantId: string, lesson: CourseLesson): Promise<void>;
  delete(tenantId: string, id: string): Promise<boolean>;
}

export interface CourseLessonIdLookup {
  existingIds(tenantId: string, ids: string[]): Promise<string[]>;
}

export interface CourseLessonPreview {
  id: string;
  name: string;
  courseId: string;
}

export interface LessonAttachmentRepository {
  create(tenantId: string, attachment: LessonAttachment): Promise<void>;
  findById(tenantId: string, attachmentId: string): Promise<LessonAttachment | null>;
  listByLesson(tenantId: string, lessonId: string): Promise<LessonAttachment[]>;
  listReadyByLesson(tenantId: string, lessonId: string): Promise<LessonAttachment[]>;
  markReady(tenantId: string, attachmentId: string, sizeBytes: number): Promise<LessonAttachment | null>;
  delete(tenantId: string, attachmentId: string): Promise<boolean>;
}

export interface ProductDownloadAssetRepository {
  create(tenantId: string, asset: ProductDownloadAsset): Promise<void>;
  findById(tenantId: string, assetId: string): Promise<ProductDownloadAsset | null>;
  listByProduct(tenantId: string, productId: string): Promise<ProductDownloadAsset[]>;
  listReadyByProduct(tenantId: string, productId: string): Promise<ProductDownloadAsset[]>;
  markReady(tenantId: string, assetId: string, sizeBytes: number, version: { replacesAssetId: string | undefined; versionNote: string | null; now: string }): Promise<ProductDownloadAsset | null>;
  delete(tenantId: string, assetId: string): Promise<boolean>;
}

export interface PostSearchRow {
  post: Post;
  lessonId: string;
}

export interface PostRepository {
  createPost(tenantId: string, post: Post, fanoutJob?: NotificationFanoutJob, subscriberUserIds?: string[]): Promise<Post>;
  findById(tenantId: string, id: string): Promise<Post | null>;
  findByIds(tenantId: string, ids: string[]): Promise<Post[]>;
  countByAuthorSince(
    tenantId: string,
    query: { authorUserId: string; since: string },
  ): Promise<number>;
  listRecentBodiesByAuthor(
    tenantId: string,
    query: { authorUserId: string; since: string; limit: number },
  ): Promise<string[]>;
  listByAuthor(tenantId: string, authorUserId: string): Promise<Post[]>;
  listThreadsForContext(
    tenantId: string,
    query: {
      contextKind: PostContextKind;
      contextId: string;
      cursor?: string;
      limit: number;
      /** 'asc' (lesson discussions, default) or 'desc' (space feeds, newest first). */
      order?: 'asc' | 'desc';
    },
  ): Promise<{ threads: Array<{ post: Post; replyCount: number }>; nextCursor: string | null }>;
  /** Newest-first root threads across several space contexts, for the aggregated home feed. */
  listThreadsForSpaces(
    tenantId: string,
    query: { spaceIds: string[]; cursor?: string; limit: number },
  ): Promise<{ threads: Array<{ post: Post; replyCount: number }>; nextCursor: string | null }>;
  listReplies(tenantId: string, rootPostId: string): Promise<Post[]>;
  listRepliesForRoots(tenantId: string, rootPostIds: string[]): Promise<Map<string, Post[]>>;
  countRepliesIncludingDeleted(tenantId: string, rootPostIds: string[]): Promise<Map<string, number>>;
  updateBody(
    tenantId: string,
    input: { id: string; body: string; bodyFormat: Post['bodyFormat']; editedAt: string },
  ): Promise<Post | null>;
  /** Clears pinnedAt when marking a post deleted. */
  softDelete(tenantId: string, input: { id: string; deletedAt: string; deletedBy: 'author' | 'moderator'; deletedByUserId: string }): Promise<Post | null>;
  purge(tenantId: string, id: string, audit: TenantAuditEventInput): Promise<boolean>;
  setPinned(tenantId: string, input: { id: string; pinnedAt: string | null }): Promise<Post | null>;
  listPinnedForContext(
    tenantId: string,
    query: { contextKind: PostContextKind; contextId: string; limit: number },
  ): Promise<Post[]>;
  countPinnedForContext(
    tenantId: string,
    query: { contextKind: PostContextKind; contextId: string },
  ): Promise<number>;
  /** Newest non-deleted root post per space, keyed by space id; spaces without one are absent. */
  latestRootPostAt(tenantId: string, spaceIds: string[]): Promise<Map<string, string>>;
  search(
    tenantId: string,
    query: { query: string; lessonIds: string[]; spaceIds: string[]; limit: number },
  ): Promise<PostSearchRow[]>;
}

export interface PostReportRepository {
  open(tenantId: string, report: PostReport, event: PostReportEvent): Promise<PostReport | null>;
  findById(tenantId: string, id: string): Promise<PostReport | null>;
  listByStatus(
    tenantId: string,
    query: { status: PostReportStatus; cursor?: string; limit: number },
  ): Promise<{ reports: PostReport[]; nextCursor: string | null }>;
  countOpenByPost(tenantId: string, postIds: string[]): Promise<Map<string, number>>;
  countOpen(tenantId: string): Promise<number>;
  resolve(
    tenantId: string,
    input: {
      id: string;
      status: 'dismissed' | 'resolved';
      resolvedAt: string;
      resolvedByUserId: string;
    },
    event: PostReportEvent,
  ): Promise<PostReport | null>;
  resolveAllForPost(
    tenantId: string,
    input: { postId: string; resolvedAt: string; resolvedByUserId: string },
    event: (reportId: string) => PostReportEvent,
  ): Promise<number>;
}

export interface SpaceRepository {
  list(tenantId: string, options?: { includeArchived?: boolean }): Promise<Space[]>;
  findById(tenantId: string, id: string): Promise<Space | null>;
  findBySlug(tenantId: string, slug: string): Promise<Space | null>;
  create(tenantId: string, space: Space): Promise<void>;
  update(tenantId: string, space: Space): Promise<Space | null>;
  setArchived(tenantId: string, input: { id: string; archivedAt: string | null }): Promise<Space | null>;
  delete(tenantId: string, id: string): Promise<boolean>;
  stats(tenantId: string, spaceIds: string[]): Promise<Map<string, SpaceStats>>;
}

export interface PostReactionRepository {
  /** Idempotent: returns false when the (post, user, emoji) reaction already exists. */
  add(
    tenantId: string,
    input: { postId: string; userId: string; emoji: ReactionEmoji; createdAt: string },
  ): Promise<boolean>;
  /** Idempotent: returns false when there was nothing to remove. */
  remove(tenantId: string, input: { postId: string; userId: string; emoji: ReactionEmoji }): Promise<boolean>;
  summarize(
    tenantId: string,
    input: { postIds: string[]; viewerUserId: string },
  ): Promise<Map<string, ReactionSummary[]>>;
}

export interface SpaceSubscription {
  tenantId: string;
  userId: string;
  spaceId: string;
  createdAt: string;
}

export interface SpaceSubscriptionRepository {
  follow(tenantId: string, input: { userId: string; spaceId: string; createdAt: string }): Promise<void>;
  unfollow(tenantId: string, input: { userId: string; spaceId: string }): Promise<boolean>;
  /** Keyset page over followers ordered by user id; the fan-out drain resumes from `afterUserId`. */
  listFollowersPage(
    tenantId: string,
    query: { spaceId: string; afterUserId: string | null; limit: number },
  ): Promise<SpaceSubscription[]>;
  listForUser(tenantId: string, input: { userId: string; spaceIds: string[] }): Promise<SpaceSubscription[]>;
}

export interface SpaceSeenRepository {
  markSeen(tenantId: string, input: { userId: string; spaceId: string; seenAt: string }): Promise<void>;
  listForUser(
    tenantId: string,
    input: { userId: string; spaceIds: string[] },
  ): Promise<Array<{ spaceId: string; seenAt: string }>>;
}

export interface ThreadSubscription {
  tenantId: string;
  userId: string;
  rootPostId: string;
  createdAt: string;
  mutedAt: string | null;
}

export interface ThreadSubscriptionRepository {
  upsert(tenantId: string, input: { userId: string; rootPostId: string; createdAt: string }): Promise<ThreadSubscription>;
  mute(tenantId: string, input: { userId: string; rootPostId: string; mutedAt: string }): Promise<ThreadSubscription | null>;
  /** Keyset page over subscribers ordered by user id; the fan-out drain resumes from `afterUserId`. */
  listSubscribersPage(
    tenantId: string,
    query: { rootPostId: string; afterUserId: string | null; limit: number },
  ): Promise<ThreadSubscription[]>;
  listForUser(tenantId: string, input: { userId: string; rootPostIds: string[] }): Promise<ThreadSubscription[]>;
}

export interface SpaceEventRepository {
  findById(tenantId: string, id: string): Promise<SpaceEvent | null>;
  insert(tenantId: string, event: SpaceEvent, fanoutJob?: NotificationFanoutJob): Promise<SpaceEvent>;
  update(
    tenantId: string,
    eventId: string,
    change: SpaceEventChange,
    updatedAt: string,
  ): Promise<Result<SpaceEvent, AppError>>;
  softDelete(tenantId: string, input: { id: string; deletedAt: string }): Promise<SpaceEvent | null>;
  /** 'upcoming' returns events ending at or after `now` ascending, 'past' the rest descending. */
  listForSpace(
    tenantId: string,
    query: { spaceId: string; scope: 'upcoming' | 'past'; now: string; cursor?: string; limit: number },
  ): Promise<{ events: SpaceEvent[]; nextCursor: string | null }>;
  listUpcomingForSpaces(
    tenantId: string,
    query: { spaceIds: string[]; now: string; limit: number },
  ): Promise<SpaceEvent[]>;
}

export interface SpaceEventRsvpRepository {
  upsert(
    tenantId: string,
    input: { eventId: string; userId: string; status: SpaceEventRsvpStatus; updatedAt: string },
  ): Promise<SpaceEventRsvp>;
  countsForEvents(
    tenantId: string,
    eventIds: string[],
  ): Promise<Map<string, { going: number; notGoing: number }>>;
  listForViewer(
    tenantId: string,
    input: { userId: string; eventIds: string[] },
  ): Promise<SpaceEventRsvp[]>;
}

export interface DmConversationRepository {
  findById(tenantId: string, id: string): Promise<DmConversation | null>;
  findByParticipants(
    tenantId: string,
    pair: { low: string; high: string },
  ): Promise<DmConversation | null>;
  insert(tenantId: string, conversation: DmConversation): Promise<DmConversation>;
  listForParticipant(
    tenantId: string,
    query: { userId: string; cursor?: string; limit: number },
  ): Promise<{ conversations: DmConversation[]; nextCursor: string | null }>;
  countCreatedBySince(
    tenantId: string,
    query: { createdByUserId: string; since: string },
  ): Promise<number>;
  countUnreadForParticipant(tenantId: string, userId: string): Promise<number>;
  applyLastMessage(
    tenantId: string,
    input: {
      conversationId: string;
      lastMessageId: string;
      lastMessageAt: string;
      lastMessageSnippet: string;
      lastMessageSenderUserId: string;
    },
  ): Promise<DmConversation | null>;
}

export interface DmMessageRepository {
  insert(tenantId: string, message: DmMessage): Promise<DmMessage>;
  listForConversation(
    tenantId: string,
    query: { conversationId: string; cursor?: string; limit: number },
  ): Promise<{ messages: DmMessage[]; nextCursor: string | null }>;
  countRecentBySender(tenantId: string, senderUserId: string, sinceIso: string): Promise<number>;
}

export interface DmConversationStateRepository {
  findForViewer(
    tenantId: string,
    input: { userId: string; conversationIds: string[] },
  ): Promise<DmConversationState[]>;
  markRead(
    tenantId: string,
    input: { conversationId: string; userId: string; lastReadAt: string },
  ): Promise<DmConversationState>;
}

export interface MemberBlockRepository {
  /** Idempotent: returns false when the pair is already blocked in this direction. */
  block(tenantId: string, block: MemberBlock): Promise<boolean>;
  /** Idempotent: returns false when there was nothing to remove. */
  unblock(tenantId: string, input: { blockerUserId: string; blockedUserId: string }): Promise<boolean>;
  findDirections(
    tenantId: string,
    query: { viewerUserId: string; otherUserIds: string[] },
  ): Promise<Map<string, DmBlockDirections>>;
}

export interface DmReportRepository {
  /** Returns null when the reporter already has an open report on the conversation. */
  open(tenantId: string, report: DmReport): Promise<DmReport | null>;
  listByStatus(
    tenantId: string,
    query: { status: DmReportStatus; cursor?: string; limit: number },
  ): Promise<{ reports: DmReport[]; nextCursor: string | null }>;
  countOpen(tenantId: string): Promise<number>;
  resolve(
    tenantId: string,
    input: { id: string; resolvedAt: string; resolvedByUserId: string },
  ): Promise<DmReport | null>;
}

export interface NotificationRepository {
  insert(tenantId: string, notification: Notification): Promise<Notification>;
  insertMany(tenantId: string, notifications: Notification[]): Promise<Notification[]>;
  listForRecipient(
    tenantId: string,
    query: {
      recipientUserId: string;
      cursor?: string;
      limit: number;
      excludeDms?: boolean;
      unreadOnly?: boolean;
    },
  ): Promise<{ notifications: Notification[]; nextCursor: string | null }>;
  markRead(tenantId: string, input: { id: string; recipientUserId: string; readAt: string }): Promise<Notification | null>;
  markAllRead(tenantId: string, input: { recipientUserId: string; readAt: string }): Promise<number>;
  unreadCount(
    tenantId: string,
    recipientUserId: string,
    options?: { excludeDms?: boolean },
  ): Promise<number>;
  /** Collapse guard: one bell item and one e-mail per conversation burst. */
  hasUnreadDmNotification(
    tenantId: string,
    recipientUserId: string,
    conversationId: string,
  ): Promise<boolean>;
  markDmConversationRead(
    tenantId: string,
    input: { recipientUserId: string; conversationId: string; readAt: string },
  ): Promise<number>;
}

export interface NotificationFanoutAccess {
  userId: string;
  member: Member | null;
  isStaff: boolean;
  activeProductIds: string[];
  accessItems: Product['accessItems'];
}

export interface NotificationFanoutBatchRepository {
  listAccessForUsers(tenantId: string, userIds: string[], now: string): Promise<NotificationFanoutAccess[]>;
  listStaffPage(
    tenantId: string,
    input: { afterUserId: string | null; limit: number },
  ): Promise<Array<{ userId: string; email: string; language: Member['language']; memberId?: string | null }>>;
  subscribeStaff(
    tenantId: string,
    input: { rootPostId: string; userIds: string[]; createdAt: string },
  ): Promise<void>;
  listNotificationsForSource(
    tenantId: string,
    sourceKey: string,
    userIds: string[],
  ): Promise<Notification[]>;
}

export interface NotificationFanoutJobRepository {
  claimDue(input: { now: string; limit: number; leaseUntil: string }): Promise<NotificationFanoutJob[]>;
  save(
    tenantId: string,
    input: {
      id: string;
      status: NotificationFanoutStatus;
      attempts: number;
      cursorUserId: string | null;
      nextAttemptAt: string;
      updatedAt: string;
    },
  ): Promise<void>;
}

export interface NotificationDeliveryContext {
  recipientMemberId: string | null;
  recipientEmail: string | null;
  tenantName: string;
  /** Lesson name for lesson contexts, space name for space contexts. */
  contextName: string;
  contextUrl: string;
  language: Language;
}

export interface NotificationChannelPort {
  deliver(notification: Notification, context: NotificationDeliveryContext): Promise<Result<void, AppError>>;
}

/**
 * Cross-instance transports cap the payload, so events carry identifiers only
 * and the client refetches the record it needs.
 *
 * @public
 */
export interface RealtimeNotificationEvent {
  kind: 'notification';
  tenantId: string;
  recipientUserId: string;
  notificationId: string;
  /** Optional so an event published by an instance that predates the field still delivers. */
  notificationKind?: Notification['kind'];
  createdAt: string;
}

/**
 * Direct messages collapse into a single bell notification per conversation, so
 * an open conversation needs its own lightweight live signal.
 */
/** @public */
export interface RealtimeDmEvent {
  kind: 'dm';
  tenantId: string;
  recipientUserId: string;
  conversationId: string;
  createdAt: string;
}

export type RealtimeEvent = RealtimeNotificationEvent | RealtimeDmEvent;

/** @public */
export interface RealtimeScope {
  tenantId: string;
  recipientUserId: string;
}

export interface RealtimeBusPort {
  publish(event: RealtimeEvent): void;
  subscribe(scope: RealtimeScope, listener: (event: RealtimeEvent) => void): () => void;
}

export interface DiscussionLinkPort {
  lessonDiscussionUrl(input: {
    tenantId: string;
    tenantSlug: string | null;
    courseId: string | null;
    lessonId: string;
  }): Promise<string>;
  spaceUrl(input: { tenantId: string; tenantSlug: string | null; spaceId: string; rootPostId?: string }): Promise<string>;
  conversationUrl(input: { tenantId: string; tenantSlug: string | null; conversationId: string }): Promise<string>;
  eventUrl(input: { tenantId: string; tenantSlug: string | null; spaceId: string; eventId: string }): Promise<string>;
}

export interface MemberCourseProgressRepository {
  findByMemberAndCourse(
    tenantId: string,
    input: { memberId: string; courseId: string },
  ): Promise<MemberCourseProgress | null>;
  listByMember(tenantId: string, memberId: string): Promise<MemberCourseProgress[]>;
  addCompletedLesson(
    tenantId: string,
    input: { id: string; memberId: string; courseId: string; lessonId: string; now: string },
  ): Promise<MemberCourseProgress>;
  removeCompletedLesson(
    tenantId: string,
    input: { memberId: string; courseIds: string[]; lessonId: string; now: string },
  ): Promise<MemberCourseProgress[]>;
  setLastViewed(
    tenantId: string,
    input: {
      id: string;
      memberId: string;
      courseId: string;
      lessonId?: string;
      moduleId?: string;
      chapterId?: string;
      now: string;
    },
  ): Promise<MemberCourseProgress>;
  update(tenantId: string, progress: MemberCourseProgress): Promise<MemberCourseProgress | null>;
  countReferencingLesson(tenantId: string, lessonId: string): Promise<number>;
}

export interface MemberRepository {
  findById(tenantId: string, memberId: string): Promise<Member | null>;
  findByEmail(tenantId: string, email: string): Promise<Member | null>;
  listWithProductIds(tenantId: string, now: string): Promise<MemberWithProductIds[]>;
  create(tenantId: string, member: Member): Promise<void>;
  updateEmail(tenantId: string, memberId: string, email: string): Promise<Member | null>;
  updateDisplayName(
    tenantId: string,
    memberId: string,
    displayName: string | null,
  ): Promise<Member | null>;
  updateLanguage(
    tenantId: string,
    memberId: string,
    language: Language | null,
  ): Promise<Member | null>;
  updateVideoAutoplay(
    tenantId: string,
    memberId: string,
    videoAutoplay: boolean,
  ): Promise<Member | null>;
  updateDmOptOut(
    tenantId: string,
    memberId: string,
    dmOptOutAt: string | null,
  ): Promise<Member | null>;
  setBanned(
    tenantId: string,
    input: {
      memberId: string;
      bannedAt: string | null;
      reason: string | null;
      actorUserId: string;
    },
    event: MemberBanEvent,
  ): Promise<Member | null>;
}

export interface MemberEventRepository {
  append(
    tenantId: string,
    event: Omit<MemberEvent, 'tenantId'>,
  ): Promise<void>;
  listForMember(tenantId: string, memberId: string): Promise<MemberEvent[]>;
  listForTimeline?(tenantId: string, memberId: string): Promise<MemberTimelineSourceEvent[]>;
}

export interface MemberPseudonymization {
  memberId: string;
  deletedAt: string;
  tombstoneEmail: string;
  severedUserId: string;
  postAuthorDisplay: string;
}

/** @public */
export interface MemberPseudonymizationResult {
  alreadyDeleted: boolean;
  authUserErased: boolean;
  deletedTeamInvitations: number;
  erasureRequestId: string | null;
  /** Avatar serve path cleared from the row, so the caller can delete the stored object the transaction cannot reach. */
  avatarUrl: string | null;
  buyerAttachmentKeys?: string[];
  closedSubscriptions: Pick<MemberSubscription, 'id' | 'provider' | 'providerSubscriptionId' | 'mode'>[];
}

/**
 * Member removal is pseudonymization, never row deletion: order/subscription
 * history must survive for accounting retention while every personal datum on
 * the member (and the orphaned auth user) is erased in one atomic operation.
 */
export interface MemberErasurePort {
  pseudonymize(
    tenantId: string,
    input: MemberPseudonymization,
  ): Promise<MemberPseudonymizationResult | null>;
}

export interface MemberErasureRequestRepository {
  /** Projection row and requested event commit together; the partial unique index rejects a second open request. */
  create(
    tenantId: string,
    request: MemberErasureRequest,
    event: MemberErasureRequestEvent,
  ): Promise<'created' | 'already-open'>;
  findOpenForMember(
    tenantId: string,
    memberId: string,
  ): Promise<MemberErasureRequest | null>;
  findLatestForMember(
    tenantId: string,
    memberId: string,
  ): Promise<MemberErasureRequest | null>;
  list(
    tenantId: string,
    query: { status?: MemberErasureRequestStatus },
  ): Promise<MemberErasureRequestWithMember[]>;
  /** Terminal transition and its event commit together; returns null when the request is no longer open. */
  resolve(
    tenantId: string,
    input: {
      id: string;
      status: Exclude<MemberErasureRequestStatus, 'open'>;
      resolvedAt: string;
      resolvedByUserId: string | null;
      resolutionNote: string | null;
    },
    event: MemberErasureRequestEvent,
  ): Promise<MemberErasureRequest | null>;
}

export interface ProductGrantRepository {
  findById(tenantId: string, grantId: string): Promise<ProductGrant | null>;
  findGrant(tenantId: string, memberId: string, productId: string, mode?: 'live' | 'test'): Promise<ProductGrant | null>;
  createGrant(tenantId: string, grant: ProductGrant): Promise<boolean>;
  setGrantWindow(
    tenantId: string,
    grantId: string,
    window: {
      startsAt: string;
      expiresAt: string | null;
      occurredAt: string;
      expected?: Pick<ProductGrant, 'memberId' | 'startsAt' | 'expiresAt'>;
    },
  ): Promise<ProductGrant | null | 'changed'>;
  revokeGrant(tenantId: string, grantId: string, expiresAt: string): Promise<ProductGrant | null>;
  listForMemberWithProductNames(tenantId: string, memberId: string, now: string): Promise<MemberGrant[]>;
  listActiveForMember(tenantId: string, memberId: string, now: string): Promise<ProductGrant[]>;
  listGrantedProducts(tenantId: string, memberId: string): Promise<Product[]>;
}

export interface TenantApiKeyRepository {
  listByTenant(tenantId: string): Promise<TenantApiKey[]>;
  create(tenantId: string, apiKey: TenantApiKey): Promise<boolean>;
  findActiveByHash(tenantId: string, keyHash: string): Promise<TenantApiKey | null>;
  revoke(tenantId: string, id: string, revokedAt: string): Promise<TenantApiKey | null>;
}

export interface ChangeProposalWithdrawal {
  at: string;
  actorUserId: string;
  nextEventId(): string;
}

/** Revoking or purging a key withdraws that key's pending change proposals and deletes its empty groups in the same transaction. */
export interface ShopManagementKeyRepository {
  listByTenant(tenantId: string): Promise<ShopManagementKey[]>;
  create(tenantId: string, key: ShopManagementKey, event: ShopManagementKeyEvent): Promise<void>;
  findByHash(tenantId: string, keyHash: string): Promise<ShopManagementKey | null>;
  revoke(
    tenantId: string,
    id: string,
    revokedAt: string,
    event: ShopManagementKeyEvent,
    withdrawal: ChangeProposalWithdrawal,
  ): Promise<ShopManagementKey | null>;
  purge(
    tenantId: string,
    event: (apiKeyId: string) => ShopManagementKeyEvent,
    withdrawal: ChangeProposalWithdrawal,
  ): Promise<number>;
}

export type SignInClientWriteRefusal =
  | 'host_unavailable'
  | 'workspace_unavailable'
  | 'client_not_found'
  | 'credential_version_changed'
  | 'client_retired';

export interface SignInClientMutation {
  at: string;
  eventId: string;
}

interface SignInClientSecretState {
  secretHash: string;
  secretExpiresAt: string;
}

export interface NewSignInClient extends SignInClientMutation, SignInClientSecretState {
  id: string;
  name: string;
  redirectHost: string;
  redirectUris: string[];
}

export interface SignInClientRepository {
  create(tenantId: string, input: NewSignInClient): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
  findById(tenantId: string, id: string): Promise<SignInClientPublic | null>;
  list(tenantId: string, query: { cursor?: string; limit: number }): Promise<SignInClientPage>;
  rotate(tenantId: string, id: string, input: SignInClientMutation & SignInClientSecretState & {
    expectedCredentialVersion: number;
  }): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
  disable(tenantId: string, id: string, input: SignInClientMutation): Promise<Result<SignInClientPublic, SignInClientWriteRefusal>>;
}

export interface SignInClientCrypto {
  generateId(): string;
  generateSecret(): string;
  hash(secret: string): string;
}

export interface ApplicationKeyRepository {
  listByTenant(tenantId: string, query: ApplicationKeyPageQuery): Promise<ApplicationKey[]>;
  create(tenantId: string, key: ApplicationKey, event: ShopManagementKeyEvent): Promise<void>;
  findByHash(tenantId: string, keyHash: string): Promise<ApplicationKey | null>;
  revoke(tenantId: string, id: string, revokedAt: string, event: ShopManagementKeyEvent): Promise<ApplicationKey | null>;
}

export interface EntitlementSubjectReads {
  findAccountByEmail(email: string): Promise<{ userId: string; emailVerified: boolean } | null>;
  findAccountById(userId: string): Promise<{ userId: string; emailVerified: boolean } | null>;
  findMemberByUser(tenantId: string, userId: string): Promise<Member | null>;
  findMemberById(tenantId: string, memberId: string): Promise<Member | null>;
  hasSignedIn(tenantId: string, memberId: string, userId: string): Promise<boolean>;
  listActiveGrants(tenantId: string, memberId: string, now: string): Promise<ProductGrant[]>;
  listSubscriptions(tenantId: string, memberId: string): Promise<MemberSubscription[]>;
}

export interface EntitlementSubjectReader {
  readInSnapshot<T>(read: (reader: EntitlementSubjectReads) => Promise<T>): Promise<T>;
}

export interface ApplicationKeyRateLimitRepository {
  claim(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'day';
    windowStartedAt: string;
    limit: number;
    weight: number;
  }): Promise<boolean>;
  release(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'day';
    windowStartedAt: string;
    weight: number;
  }): Promise<void>;
}

export interface ShopManagementKeyRateLimitRepository {
  claim(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'day';
    windowStartedAt: string;
    limit: number;
  }): Promise<boolean>;
  release(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'day';
    windowStartedAt: string;
  }): Promise<void>;
}

export interface ShopManagementKeyEventRepository {
  record(tenantId: string, event: ShopManagementKeyEvent): Promise<void>;
  list(
    tenantId: string,
    query: { apiKeyId?: string; cursor?: string; limit: number; shopKeysOnly?: boolean },
  ): Promise<ShopManagementKeyEventPage>;
}

export interface ImportAuditEventRepository {
  append(tenantId: string, event: ImportAuditEvent): Promise<void>;
  findLatestByImportKey(
    tenantId: string,
    kind: ImportAuditResourceType,
    importKey: string,
  ): Promise<ImportAuditEvent | null>;
  listByApiKey(
    tenantId: string,
    apiKeyId: string,
    query: { cursor?: string; limit: number },
  ): Promise<{ events: ImportAuditEvent[]; nextCursor: string | null }>;
}

/**
 * `version` carries the snapshot of the state the import writes; it is absent
 * for an unchanged record and inserted in the same transaction as the write.
 */
export type ImportContentMutation = { version?: EntityVersionRecord } & (
  | { kind: 'course'; action: 'created' | 'updated' | 'unchanged'; resource: Course; event: ImportAuditEvent }
  | { kind: 'module'; action: 'created' | 'updated' | 'unchanged'; resource: CourseModule; event: ImportAuditEvent }
  | { kind: 'lesson'; action: 'created' | 'updated' | 'unchanged'; resource: CourseLesson; event: ImportAuditEvent; edition?: LessonEditionInput }
  | { kind: 'product'; action: 'created' | 'updated' | 'unchanged'; resource: Product; event: ImportAuditEvent }
);

export interface CourseContentWriteReachability {
  publishedProducts: Product[];
  modules: CourseModule[];
}

export interface ImportContentPlan {
  kind: ImportContentKind;
  action: ImportContentMutation['action'];
  importKey: string;
  resourceId: string;
  accessCourseIds: string[];
}

export type ImportLockedTarget = { createdAt: string } & (
  | { kind: 'course'; archivedAt: string | null }
  | { kind: 'module' }
  | { kind: 'lesson' }
  | { kind: 'product'; product: Product }
);

export interface ImportLockedState extends CourseContentWriteReachability {
  latestEvent: ImportAuditEvent | null;
  target: ImportLockedTarget | null;
}

export interface ImportContentRepository {
  commit(
    tenantId: string,
    plan: ImportContentPlan,
    decideOnLockedRows: (state: ImportLockedState) => Result<ImportContentMutation, AppError>,
  ): Promise<'saved' | 'conflict' | 'slug_taken' | { refused: AppError }>;
}

export interface ImportAuthUserState {
  id: string;
  email: string;
  credentialPassword: string | null;
  hasCredentialAccount: boolean;
}

export interface ImportMemberResource {
  id: string;
  tenantId: string;
  userId: string;
  email: string;
  displayName: string;
  legacyId: string | null;
  createdAt: string;
}

export type ImportUsersMutation =
  | {
      kind: 'member';
      action: 'created' | 'updated' | 'unchanged';
      resource: ImportMemberResource;
      authUser: {
        action: 'create' | 'keep';
        name: string;
        emailVerified: true;
      };
      event: ImportAuditEvent;
    }
  | {
      kind: 'grant';
      action: 'created' | 'updated' | 'unchanged';
      resource: ProductGrant;
      event: ImportAuditEvent;
    }
  | {
      kind: 'progress';
      action: 'created' | 'updated' | 'unchanged';
      resource: MemberCourseProgress;
      event: ImportAuditEvent;
    };

export interface ImportUsersReader {
  findAuthUserByEmail(tenantId: string, email: string): Promise<ImportAuthUserState | null>;
  findMemberById(tenantId: string, memberId: string): Promise<ImportMemberResource | null>;
  findMemberByEmail(tenantId: string, email: string): Promise<ImportMemberResource | null>;
  findGrantById(tenantId: string, grantId: string): Promise<ProductGrant | null>;
  findGrantByPair(
    tenantId: string,
    input: { memberId: string; productId: string },
  ): Promise<ProductGrant | null>;
  findProgressById(tenantId: string, progressId: string): Promise<MemberCourseProgress | null>;
  findProgressByPair(
    tenantId: string,
    input: { memberId: string; courseId: string },
  ): Promise<MemberCourseProgress | null>;
}

export interface ImportUsersRepository extends ImportUsersReader {
  commit(tenantId: string, mutation: ImportUsersMutation): Promise<'saved' | 'conflict'>;
}

export interface TenantRedirectReader {
  findByFromPath(tenantId: string, fromPath: string): Promise<TenantRedirect | null>;
  findById(tenantId: string, redirectId: string): Promise<TenantRedirect | null>;
  listPage(tenantId: string, query: TenantRedirectListQuery): Promise<TenantRedirectPage>;
}

export interface TenantRedirectRepository extends TenantRedirectReader {
  create(tenantId: string, redirect: TenantRedirect): Promise<'saved' | 'path_taken'>;
  update(tenantId: string, redirect: TenantRedirect): Promise<TenantRedirect | null>;
  deleteById(tenantId: string, redirectId: string): Promise<boolean>;
  incrementHit(tenantId: string, redirectId: string): Promise<void>;
}

export type ImportRedirectMutation = {
  action: 'created' | 'updated' | 'unchanged';
  resource: TenantRedirect;
  event: ImportAuditEvent;
};

export interface ImportRedirectRepository extends TenantRedirectRepository {
  commit(
    tenantId: string,
    mutation: ImportRedirectMutation,
  ): Promise<'saved' | 'conflict' | 'path_taken'>;
}

export interface ApiKeyRateLimitRepository {
  claim(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'hour' | 'day' | 'import-validate-records';
    windowStartedAt: string;
    limit: number;
    cost?: number;
  }): Promise<boolean>;
  release(tenantId: string, input: {
    apiKeyId: string;
    period: 'minute' | 'hour' | 'day' | 'import-validate-records';
    windowStartedAt: string;
    cost?: number;
  }): Promise<void>;
}

export interface CertificateAdmissionDirectory {
  readSnapshot(): Promise<{ workspaceSlugs: string[]; verifiedDomains: string[] }>;
}

export interface PublicRateLimitRepository {
  claim(input: {
    scope: string;
    key: string;
    windowStartedAt: string;
    expiresAt: string;
    limit: number;
  }): Promise<boolean>;
  purgeExpired(before: string): Promise<number>;
}

export interface PublicRateLimitReader {
  hasCapacity(input: Omit<Parameters<PublicRateLimitRepository['claim']>[0], 'expiresAt'>): Promise<boolean>;
}

export interface TenantSecretRepository {
  listByTenant(tenantId: string): Promise<TenantSecret[]>;
  findByKey(tenantId: string, key: TenantSecretKey): Promise<TenantSecret | null>;
  upsert(tenantId: string, secret: TenantSecret): Promise<TenantSecret>;
  upsertMany(tenantId: string, secrets: readonly TenantSecret[], options?: { remove?: readonly TenantSecretKey[] }): Promise<TenantSecret[]>;
  delete(tenantId: string, key: TenantSecretKey): Promise<boolean>;
}

export interface TenantSecretScanPort {
  listAll(): Promise<TenantSecret[]>;
  deleteById(id: string): Promise<boolean>;
}

export interface SecretCrypto {
  encrypt(plaintext: string): { ciphertext: string; iv: string; authTag: string };
  decrypt(input: { ciphertext: string; iv: string; authTag: string }): Result<string, AppError>;
}

export interface TenantSecretResolver {
  resolve(tenantId: string, key: TenantSecretKey): Promise<Result<string, AppError>>;
}

export interface WorkspaceTenantSecretResolver extends TenantSecretResolver {
  readonly scope: 'workspace';
}

export interface PaymentWebhookEvent {
  providerLookupRefused?: true;
  apiVersion?: string | null;
  foreignTenant?: true;
  invoiceLookupSucceeded?: true;
  invoiceLookupFailed?: true;
  tenantIds?: string[];
  customerId?: string | null;
  livemode?: boolean;
  mode?: 'live' | 'test';
  id: string;
  type: string;
  objectId: string | null;
  createdAt?: string | null;
  checkoutSession: {
    email: string | null;
    customerName?: string | null;
    customerCountry?: string | null;
    billing?: Order['billing'];
    termsAccepted?: boolean;
    paymentStatus?: 'paid' | 'unpaid' | 'no_payment_required' | null;
    subscriptionId: string | null;
    paymentIntentId?: string | null;
    chargeId?: string | null;
    invoiceId?: string | null;
    amountTotalCents?: number | null;
    discountTotalCents?: number | null;
    shipping?: CollectedShipping | null;
    shippingCostCents?: number | null;
    metadata: {
      attribution?: Order['attribution'];
      tenantId: string | null;
      productId: string | null;
      priceId: string | null;
      memberEmail: string | null;
      language: string | null;
      checkoutConsentCaptureId?: string | null;
      couponCheckoutSessionId?: string | null;
      checkoutSnapshotId?: string | null;
      directCheckout?: boolean;
      stripeTerms?: boolean;
      termsUrl?: string | null;
      privacyUrl?: string | null;
      salesLinkId?: string | null;
      productIds?: string | null;
    };
  } | null;
  invoiceNeedsPaymentLookup?: true;
  invoiceNeedsLineLookup?: true;
  invoiceUnparseable?: true;
  invoice?: {
    subscriptionId: string | null;
    chargeId?: string | null;
    paymentIntentId?: string | null;
    amountCents: number | null;
    currency: string | null;
    periodEnd: string | null;
    renewsSubscription?: false;
  } | null;
  adjustment?: {
    chargeId: string | null;
    paymentIntentId: string | null;
    invoiceId: string | null;
    refund?: PaymentRefundCoverage | null;
  } | null;
  subscription?: {
    id: string;
    status: string | null;
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
    endedAt: string | null;
  } | null;
}

export interface StripeWebhookOwnershipReader {
  hasForeignOwner(tenantId: string, ids: {
    customer?: string;
    subscription?: string;
    invoice?: string;
    checkoutSession?: string;
    paymentIntent?: string;
    charge?: string;
  }): Promise<boolean>;
}

export interface StripeWebhookSourceState {
  organizationId: string | null;
  source: 'workspace' | 'organization';
  latestSwitch: {
    id: string; organizationId: string; at: string;
    change: { to: PaymentSourceChoice; sameAccountProof: boolean; credentialDigest?: string | undefined } | null;
  } | null;
  credentialDigest: string;
  observedAt: string;
}

interface StripeWebhookTenantReaders {
  tenants: TenantRepository;
  tenantDomains: TenantDomainRepository;
  surfaceAssignments: Pick<SurfaceAssignmentRepository, 'listByTenant'>;
  tenantAccess: Pick<TenantAccessReader, 'listStaffForTenant'>;
}

export interface StripeWebhookSourceTransaction {
  tenantReaders?: StripeWebhookTenantReaders;
  paymentTransaction: PaymentTransactionPort;
  paymentRefunds: PaymentRefundRepository;
  processedPaymentEvents: ProcessedPaymentEventRepository;
  paymentEventRejections: PaymentEventRejectionRepository;
  tenantSecrets: TenantSecretRepository;
  emailOutbox: EmailOutboxRepository;
}

export type StripeWebhookSourceDecision<T> =
  | { admitted: false }
  | { admitted: true; value: T; restrictedKey: StoredSecretEnvelope | null };

export interface StripeWebhookSourcePort {
  read(tenantId: string, mode: StripeMode, organizationId?: string): Promise<StripeWebhookSourceState | null>;
  inspect<T>(tenantId: string, mode: StripeMode, decide: (snapshot: {
    state: StripeWebhookSourceState | null;
    restrictedKey: StoredSecretEnvelope | null;
  }) => T, organizationId?: string): Promise<T>;
  recheckAndRun<T>(
    tenantId: string, mode: StripeMode, admits: (state: StripeWebhookSourceState | null) => boolean,
    operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>, organizationId?: string,
  ): Promise<StripeWebhookSourceDecision<T>>;
  run<T>(tenantId: string, mode: StripeMode, operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>, organizationId?: string): Promise<StripeWebhookSourceDecision<T>>;
}

export interface OrganizationStripeWebhookReader {
  isLinked(tenantId: string, organizationId: string): Promise<boolean>;
  findOwners(organizationId: string, mode: StripeMode, ids: Parameters<StripeWebhookOwnershipReader['hasForeignOwner']>[1]): Promise<string[]>;
}

export interface StripeTermsCollection {
  termsUrl: string;
  privacyUrl: string;
  termsAcceptanceMessage: string;
}

export interface PaymentProvider {
  readSubscriptionForCancellation?: SubscriptionCancellationProvider['readSubscriptionForCancellation'];
  probeOrganizationStripePermissions?(input: {
    organizationId: string;
    restrictedKey: string;
    mode: StripeMode;
    origin: string;
  }): Promise<Result<StripePermissionCheck[], AppError>>;
  configureOrganizationWebhook?(input: {
    organizationId: string;
    restrictedKey: string;
    mode: StripeMode;
    webhookUrl: string;
  }): Promise<Result<{ webhookEndpointId: string; webhookSecret: string; apiVersion: string }, AppError>>;
  checkOrganizationWebhookEndpoint?(input: {
    organizationId: string;
    restrictedKey: string;
    mode: StripeMode;
    webhookEndpointId: string;
    webhookUrl?: string;
  }): Promise<Result<{ accessible: boolean }, AppError>>;
  checkWorkspaceWebhookEndpoint?(input: {
    tenantId: string;
    restrictedKey: string;
    mode: StripeMode;
    webhookEndpointId: string;
    webhookUrl: string;
  }): Promise<Result<{ accessible: boolean }, AppError>>;
  deleteOrganizationWebhookEndpoint?(input: {
    organizationId: string;
    restrictedKey: string;
    mode: StripeMode;
    webhookEndpointId: string;
  }): Promise<Result<{ deleted: boolean; absent?: true }, AppError>>;
  listOrganizationWebhookEndpoints?(input: {
    organizationId: string;
    restrictedKey: string;
    mode: StripeMode;
  }): Promise<Result<Array<{ webhookEndpointId: string; createdAt: string }>, AppError>>;
  probeStripePermissions?(input: {
    tenantId: string;
    mode: StripeMode;
    origin: string;
    checkoutBranding?: CheckoutBranding;
  }): Promise<Result<StripePermissionCheck[], AppError>>;
  retrieveStripeSubscription?(tenantId: string, subscriptionId: string): Promise<Result<StripeSubscriptionSnapshot, AppError>>;
  listStripeSubscriptions?(tenantId: string, input: ListStripeSubscriptionsInput): Promise<Result<{ subscriptions: StripeSubscriptionListEntry[]; nextCursor: string | null }, AppError>>;
  verifyStripeKeyPair?(input: { restrictedKey: string; publishableKey: string; mode: StripeMode }): Promise<Result<true, AppError>>;
  configureWebhook?(input: {
    tenantId: string;
    restrictedKey: string;
    webhookUrl: string;
  }): Promise<Result<{ webhookEndpointId: string; webhookSecret: string }, AppError>>;
  deleteWebhookEndpoint?(input: {
    restrictedKey: string;
    webhookEndpointId: string;
  }): Promise<Result<{ deleted: true }, AppError>>;
  /** A session the provider created is returned even without its URL or client secret, so the caller can expire it before releasing stock. */
  createCheckoutSession(input: {
    attribution?: NonNullable<Order['attribution']>;
    mode?: 'live' | 'test';
    tenantId: string;
    productId: string;
    productName: string;
    salesLinkId?: string;
    checkoutSnapshotId?: string;
    purchaseSmokeReference?: string;
    checkoutBranding?: CheckoutBranding;
    directCheckout?: { termsUrl: string; privacyUrl: string; termsAcceptanceMessage: string; disclosureMessage?: string };
    stripeTerms?: StripeTermsCollection;
    lines?: { productId: string; name: string; grossCents: number; quantity?: number | undefined }[];
    shipping?: {
      allowedCountries: string[];
      phone: boolean;
      option: {
        label: string;
        amountCents: number;
        currency: string;
        deliveryEstimateDays?: { min: number; max: number };
      };
    };
    priceCents: number;
    currency: string;
    successUrl: string;
    cancelUrl: string;
    customerEmail?: string;
    language?: string;
    priceId?: string;
    recurringInterval?: 'month' | 'year';
    checkoutConsentCaptureId?: string;
    promotionCodeId?: string;
    perUnitCoupon?: { couponId: string; code: string; discountCents: number; redeemBy: string };
    couponCheckoutSessionId?: string;
    expiresAt?: string;
    inline?: boolean;
    inlineAttempt?: { id: string; generation: number };
    idempotencyKey?: string;
  }, credential?: { restrictedKey: string }): Promise<Result<{ url?: string; clientSecret?: string; sessionId: string }, AppError>>;
  ensureCouponPromotion?(input: {
    tenantId: string;
    couponId: string;
    code: string;
    kind: 'percent' | 'amount';
    value: number;
    currency: string;
    recurringDuration: 'first_invoice' | 'forever';
    stripeCouponId: string | null;
    stripePromotionCodeId: string | null;
  }): Promise<Result<{ stripeCouponId: string; stripePromotionCodeId: string }, AppError>>;
  expireCheckoutSession(input: {
    mode?: 'live' | 'test';
    tenantId: string;
    sessionId: string;
  }, credential?: { restrictedKey: string }): Promise<Result<{ expired: true }, AppError>>;
  expireOpenInlineSessions?(input: {
    mode: 'live' | 'test';
    tenantId: string;
    inlineAttemptId: string;
    createdSince: string;
    beforeGeneration: number;
  }, credential: { restrictedKey: string }): Promise<Result<{ expired: number }, AppError>>;
  cancelSubscription(input: {
    mode?: 'live' | 'test';
    tenantId: string;
    providerSubscriptionId: string;
    idempotencyKey: string;
    timing?: CancellationTiming;
  }, credential?: { restrictedKey: string }): Promise<Result<{ canceled: boolean; alreadySettled: boolean; outcome?: CancellationProviderOutcome }, AppError>>;
  createRefund?(input: {
    mode: 'live' | 'test';
    tenantId: string;
    paymentIntentId: string;
    amountCents: number;
    idempotencyKey: string;
    metadata: { orderId: string; reason: 'out_of_stock' } | { orderId: string; reason: 'staff'; refundJobId: string };
  }): Promise<Result<ProviderRefund, AppError>>;
  getRefund?(input: {
    mode: 'live' | 'test';
    tenantId: string;
    refundId: string;
  }): Promise<Result<ProviderRefund, AppError>>;
  listRefunds?(input: {
    mode: 'live' | 'test';
    tenantId: string;
    paymentIntentId: string;
    deadlineAt?: number;
  }): Promise<Result<ProviderRefund[], AppError>>;
  verifyWebhookEvent(input: {
    mode: 'live' | 'test';
    payloadRaw: string;
    signatureHeader: string;
    webhookSecret: string;
    admitProviderLookup?: () => Promise<boolean>;
  } & ({
    tenantId: string;
    credentialSource?: { kind: 'workspace' } | { kind: 'organization'; restrictedKey: string };
  } | {
    tenantId: null;
    credentialSource: { kind: 'organization'; restrictedKey: string };
  })): Promise<Result<PaymentWebhookEvent, AppError>>;
  enrichWebhookInvoice?(event: PaymentWebhookEvent, input: {
    tenantId: string;
    mode: StripeMode;
    organizationCredential?: { restrictedKey: string };
    validateCheckoutTenant?: (event: PaymentWebhookEvent) => Promise<Result<'owned' | 'foreign' | 'conflict', AppError>>;
    validateInvoiceTenant?: (event: PaymentWebhookEvent) => Promise<Result<'owned' | 'unknown' | 'foreign' | 'conflict' | 'other-mode', AppError>>;
  }): Promise<Result<PaymentWebhookEvent, AppError>>;
  test(input: {
    tenantId: string;
    appBaseUrl: string;
    checkoutBranding?: CheckoutBranding;
  }): Promise<Result<ProviderDiagnostic, AppError>>;
}

export interface InvoicingPort {
  issueInvoice(input: {
    positions?: InvoicePosition[];
    order: Order;
    billing: BillingData | null;
    productName: string;
    vat: InvoiceVatTreatment;
    providerInvoiceId: string | null;
    onProviderInvoiceCreateUncertain(): Promise<void>;
    onProviderInvoiceCreated(providerInvoiceId: string): Promise<void>;
    config: { invoiceApiKey: string; username: string };
  }): Promise<Result<{
    providerInvoiceId: string;
    invoiceNumber: string;
    status: 'issued' | 'delivered';
  }, AppError>>;
  getInvoiceStatus(input: {
    providerInvoiceId: string;
    config: { invoiceApiKey: string; username: string };
  }): Promise<Result<'issued' | 'delivered' | 'failed' | 'conflict', AppError>>;
  downloadInvoice(input: {
    providerInvoiceId: string;
    config: { invoiceApiKey: string; username: string };
  }): Promise<Result<{
    content: Uint8Array;
    contentType: 'application/pdf';
  }, AppError>>;
  testConnection(input: {
    config: { invoiceApiKey: string; username: string };
  }): Promise<Result<{ diagnostic: string }, AppError>>;
}

export interface LockedInvoiceOrder {
  order: Pick<OrderListItem, 'status' | 'billing' | 'billingCorrection'> | null;
  invoices: InvoiceRepository;
  numbers: KsefNumberRepository;
  crossBorder?: { decisions: OrderVatDecisionRepository; settings: Pick<TenantRepository, 'findSettings'> };
  listInvoiceRecords(tenantId: string): Promise<Invoice[]>;
  writeBillingCorrection(tenantId: string, billing: BillingData): Promise<void>;
  lockInvoicingSource?(tenantId: string, expectedSource: InvoicingSource): Promise<'ok' | 'configuration_changed' | 'organization_suspended'>;
}

export interface InvoiceRepository {
  listInvoiceRecordsByOrder?(tenantId: string, orderId: string): Promise<Invoice[]>;
  withInvoiceOrderLock?<T>(
    tenantId: string,
    orderId: string,
    work: (locked: LockedInvoiceOrder) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>>;
  findById(tenantId: string, id: string): Promise<Invoice | null>;
  findByIdForMember?(tenantId: string, memberId: string, id: string): Promise<Invoice | null>;
  listForMember?(tenantId: string, memberId: string): Promise<Invoice[]>;
  findCurrentByOrder(tenantId: string, orderId: string): Promise<Invoice | null>;
  findLatestRequestedEvent(tenantId: string, invoiceId: string): Promise<InvoiceEvent | null>;
  create(tenantId: string, invoice: Invoice, event: InvoiceEvent): Promise<boolean>;
  claimRetry(tenantId: string, invoice: Invoice, event: InvoiceEvent): Promise<boolean>;
  update(tenantId: string, invoice: Invoice, event: InvoiceEvent): Promise<Invoice | null>;
  appendEvent(tenantId: string, event: InvoiceEvent): Promise<void>;
  createFrozenKsef?(
    tenantId: string,
    invoice: Invoice,
    event: InvoiceEvent,
    artifact: FiscalArtifact,
    job: KsefSubmissionJob,
  ): Promise<boolean>;
  checkpointKsef?(
    tenantId: string,
    invoice: Invoice,
    event: InvoiceEvent,
  ): Promise<Invoice | null>;
}

/** @public */
export interface KsefNumberAllocation {
  p2: string;
  sequence: number;
}

export interface KsefNumberRepository {
  allocate(
    tenantId: string,
    input: { orderId: string; invoiceType: 'VAT'; year: number; allocatedAt: string; environment: KsefEnvironment; source: InvoicingSource },
  ): Promise<Result<KsefNumberAllocation, AppError>>;
}

/** @public */
export interface KsefSubmissionJob {
  id: string;
  tenantId: string;
  invoiceId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  attempts: number;
  nextAttemptAt: string;
  lockedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export type KsefSubmissionJobClaim = Pick<KsefSubmissionJob, 'attempts'>;

export interface KsefSubmissionJobRepository {
  claimDue(now: string): Promise<KsefSubmissionJob | null>;
  reschedule(
    tenantId: string,
    jobId: string,
    claim: KsefSubmissionJobClaim,
    input: { nextAttemptAt: string; error: string | null },
  ): Promise<boolean>;
  complete(tenantId: string, jobId: string, claim: KsefSubmissionJobClaim): Promise<boolean>;
}

export interface AutoInvoiceJob {
  id: string;
  tenantId: string;
  webhookEventId: string;
  orderId: string;
  status: 'queued' | 'running' | 'completed';
  attempts: number;
  nextAttemptAt: string;
  lockedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export type AutoInvoiceJobClaim = Pick<AutoInvoiceJob, 'attempts'>;

export interface AutoInvoiceJobRepository {
  enqueue(tenantId: string, job: AutoInvoiceJob): Promise<boolean>;
  claimDue(now: string): Promise<AutoInvoiceJob | null>;
  reschedule(
    tenantId: string,
    jobId: string,
    claim: AutoInvoiceJobClaim,
    input: { nextAttemptAt: string; error: string },
  ): Promise<boolean>;
  complete(tenantId: string, jobId: string, claim: AutoInvoiceJobClaim): Promise<boolean>;
}

type OrderRefundJobUpdate = Partial<Pick<OrderRefundJob,
  'status' | 'nextAttemptAt' | 'lastError' | 'providerRefundId' | 'providerRefundStatus' | 'submittedAt' | 'statusChecks' | 'keyGeneration' | 'permissionBlockedAt' | 'transientFailureStreak'>>;

export type RefundJobUpdate = OrderRefundJobUpdate & Partial<Pick<OrderStaffRefund, 'createOutcomeUnknown'>>;

export interface OrderRefundJobRepository {
  enqueue(tenantId: string, job: OrderRefundJob): Promise<boolean>;
  findByOrderId(tenantId: string, orderId: string): Promise<OrderRefundJob | null>;
  claimDue(input: { now: string; leaseMs: number }): Promise<ClaimedOrderRefundJob | null>;
  countDue(input: { now: string }): Promise<number>;
  release(
    tenantId: string,
    jobId: string,
    lease: ClaimedOrderRefundJob['lease'],
    update: OrderRefundJobUpdate & { now: string },
    staffAlerts?: readonly EmailOutboxEnqueueInput[],
  ): Promise<OrderRefundJob | null>;
  noteChargeRefunded(tenantId: string, orderId: string, now: string): Promise<OrderRefundJob | null>;
}

export interface ClaimedFreeCheckoutFulfilment {
  intent: FreeCheckoutFulfilment;
  lease: { lockedAt: string };
}

export interface DueFreeCheckoutFulfilment extends ClaimedFreeCheckoutFulfilment {
  attemptsSpent: boolean;
}

export interface FreeCheckoutFulfilmentRepository {
  open(tenantId: string, input: { event: FreeCheckoutEvent; now: string; leaseMs: number }): Promise<ClaimedFreeCheckoutFulfilment | null>;
  claimDue(input: { now: string; leaseMs: number }): Promise<DueFreeCheckoutFulfilment | null>;
  countDue(input: { now: string }): Promise<number>;
  lockStatus(tenantId: string, eventId: string): Promise<FreeCheckoutFulfilmentStatus | null>;
  settle(
    tenantId: string,
    eventId: string,
    lease: ClaimedFreeCheckoutFulfilment['lease'],
    update: { status: Exclude<FreeCheckoutFulfilmentStatus, 'failed'>; nextAttemptAt: string | null; lastError: string | null; now: string },
  ): Promise<boolean>;
  close(
    tenantId: string,
    eventId: string,
    lease: ClaimedFreeCheckoutFulfilment['lease'],
    input: { lastError: string; now: string },
  ): Promise<Exclude<FreeCheckoutFulfilmentStatus, 'pending'> | null>;
}

export interface RefundJobQueue {
  claimDue(input: { now: string; leaseMs: number }): Promise<ClaimedRefundJob | null>;
  countDue(input: { now: string }): Promise<number>;
  staffRefundWaiting(tenantId: string, orderId: string, input: { except: string }): Promise<boolean>;
  markCreateAttempt(tenantId: string, jobId: string, lease: ClaimedRefundJob['lease'], input: { keyGeneration: number; now: string }): Promise<boolean>;
  release(
    tenantId: string,
    jobId: string,
    lease: ClaimedRefundJob['lease'],
    update: RefundJobUpdate & { now: string },
    staffAlerts?: readonly EmailOutboxEnqueueInput[],
    buyerNotice?: EmailOutboxEnqueueInput,
  ): Promise<OrderRefundJob | OrderStaffRefund | null>;
}

export interface StaffRefundCreationState {
  order: Order;
  platformCommittedCents: number;
  sameRequest: OrderStaffRefund | null;
  waiting: OrderStaffRefund | null;
  hasLabel: boolean;
}

export type StaffRefundDecision =
  | { kind: 'existing'; refund: OrderStaffRefund }
  | { kind: 'create'; refund: OrderStaffRefund; packingChoiceOffered: boolean };

interface StaffRefundCreated {
  refund: OrderStaffRefund;
  created: boolean;
  returnedToStock: Array<{ productId: string; quantity: number }>;
}

export interface OrderStaffRefundRepository {
  /** Locks the order row, hands the locked state to `decide` and applies its decision in the same transaction. */
  create(
    tenantId: string,
    input: {
      orderId: string;
      requestKey: string;
      actorUserId: string;
      now: string;
      decide(state: StaffRefundCreationState): Result<StaffRefundDecision, AppError>;
    },
  ): Promise<Result<StaffRefundCreated, AppError>>;
  listByOrder(tenantId: string, orderId: string): Promise<OrderStaffRefund[]>;
  platformCommittedCents(tenantId: string, orderId: string): Promise<number>;
  platformRefundedCents(tenantId: string, orderId: string): Promise<number>;
  hasLabel(tenantId: string, orderId: string): Promise<boolean>;
  returnableStock(tenantId: string, orderId: string): Promise<Array<{ productId: string; quantity: number }>>;
  refundedCentsByOrder(tenantId: string, orderIds: readonly string[]): Promise<Map<string, number>>;
  activeRefundByOrder(tenantId: string, orderIds: readonly string[]): Promise<Map<string, Pick<OrderStaffRefund, 'status' | 'amountCents'>>>;
  noteChargeRefunded(tenantId: string, orderId: string, now: string): Promise<OrderStaffRefund[]>;
  applyExternalRefundFulfilment(
    tenantId: string,
    input: { orderId: string; providerEventId: string; now: string; refundSucceeded: boolean },
  ): Promise<'applied' | 'refund_success_unconfirmed' | 'issued_stock_unmapped' | 'already_applied' | 'order_missing' | 'cancelled_order' | 'not_to_pack' | 'staff_refund_exists' | 'label_bought' | 'shipment_exists' | 'shipment_in_progress'>;
  shipAnyway(tenantId: string, orderId: string, input: { actorUserId: string; now: string }): Promise<Result<Order, AppError>>;
}

export interface KsefCredentials {
  tenantId: string;
  credentialSlot: 'live' | 'test';
  token: string;
  contextNip: string;
}

export interface KsefStatusResult extends KsefStatus {
  ksefNumber: string | null;
  acquisitionAt: string | null;
  invoicingAt: string | null;
  permanentStorageAt: string | null;
}

export interface KsefClientPort {
  validateCredentials(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
  }): Promise<Result<{ diagnostic: string }, AppError>>;
  openSession(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
  }): Promise<Result<{ sessionReference: string }, AppError>>;
  submitInvoice(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    sessionReference: string;
    xml: string;
    invoiceHashHex: string;
  }): Promise<Result<{ invoiceReference: string }, AppError>>;
  listSessionInvoices(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    sessionReference: string;
  }): Promise<Result<Array<{
    invoiceReference: string;
    invoiceHash: string;
    status: KsefStatus;
  }>, AppError>>;
  getInvoiceStatus(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    sessionReference: string;
    invoiceReference: string;
  }): Promise<Result<KsefStatusResult, AppError>>;
  downloadUpo(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    sessionReference: string;
    invoiceReference: string | null;
    ksefNumber: string | null;
  }): Promise<Result<string, AppError>>;
  verifyDuplicateOriginal(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    originalSessionReference: string;
    originalKsefNumber: string;
    expected: {
      contextNip: string;
      invoiceType: 'VAT';
      invoiceNumber: string;
      invoiceHashHex: string;
    };
  }): Promise<Result<boolean, AppError>>;
  closeSession(input: {
    environment: KsefEnvironment;
    credentials: KsefCredentials;
    sessionReference: string;
  }): Promise<Result<void, AppError>>;
}

export interface KsefCredentialResolver {
  resolve(tenantId: string, mode?: 'live' | 'test'): Promise<Result<KsefCredentials, AppError>>;
}

export interface KsefSubmissionRepository {
  findById(tenantId: string, invoiceId: string): Promise<Invoice | null>;
  checkpointKsef(
    tenantId: string,
    invoice: Invoice,
    event: InvoiceEvent,
  ): Promise<Invoice | null>;
}

export interface FiscalArtifactRepository {
  findByKey(tenantId: string, key: string): Promise<FiscalArtifact | null>;
  store(tenantId: string, artifact: FiscalArtifact): Promise<boolean>;
}

export interface ContentHash {
  sha256(content: string | Uint8Array): string;
}

export interface Fa3Validator {
  validate(xml: string): Promise<Result<void, AppError>>;
}

export interface KsefInvoicePdf {
  render(input: { invoice: Invoice; xml: string; preview?: false } | { xml: string; preview: true }): Uint8Array;
}

export interface CouponRepository {
  findByCode(tenantId: string, normalizedCode: string): Promise<Coupon | null>;
  findById(tenantId: string, id: string): Promise<Coupon | null>;
  cacheStripeIds(
    tenantId: string,
    id: string,
    stripeIds: { stripeCouponId: string; stripePromotionCodeId: string },
  ): Promise<Coupon | null>;
}

export interface CouponManagementRepository extends CouponRepository {
  create(tenantId: string, coupon: Coupon, event: CouponEvent): Promise<Coupon | null>;
  archive(tenantId: string, id: string, event: CouponEvent): Promise<Coupon | null>;
}

export interface CouponRedemptionRepository {
  counts(
    tenantId: string,
    couponId: string,
    normalizedEmail: string,
  ): Promise<{ total: number; member: number }>;
  createOrderAndClaim(
    tenantId: string,
    input: {
      order: Order;
      redemption: CouponRedemption;
      event: CouponRedemptionEvent;
      maxRedemptions: number | null;
      maxRedemptionsPerMember: number | null;
    },
  ): Promise<boolean>;
}

export interface CouponCheckoutSessionRepository {
  create(tenantId: string, session: CouponCheckoutSession): Promise<void>;
  attachProviderSession(tenantId: string, id: string, providerSessionId: string): Promise<void>;
  findById(tenantId: string, id: string): Promise<CouponCheckoutSession | null>;
}

export interface ProductPriceHistoryRepository {
  lowestSince(
    tenantId: string,
    input: {
      productId: string;
      priceId: string | null;
      since: string;
      through: string;
      currentAmountCents: number;
    },
  ): Promise<number>;
}

export interface CouponStatsRepository {
  listOptions(tenantId: string): Promise<CouponOption[]>;
  list(
    tenantId: string,
    query: {
      partnerLabel?: string;
      couponId?: string;
      cursor?: CouponStatsCursor;
      limit: number;
      since: string;
      through: string;
    },
  ): Promise<{ items: CouponStatsItem[]; nextCursor: CouponStatsCursor | null }>;
}

export interface CheckoutConsentCaptureRepository {
  create(
    tenantId: string,
    input: { id: string; capture: CheckoutConsentCapture; createdAt: string },
  ): Promise<void>;
  findById(tenantId: string, id: string): Promise<CheckoutConsentCapture | null>;
}

/**
 * Lists videos in an external streaming library (Bunny Stream in production).
 * Credentials arrive per call so the adapter stays stateless and the use-case
 * controls which tenant secret is decrypted.
 */
export interface VideoLibraryPort {
  listVideos(input: {
    apiKey: string;
    libraryId: string;
    search: string | null;
    page: number;
    perPage: number;
  }): Promise<Result<{ videos: StreamVideo[]; totalItems: number }, AppError>>;
}

export interface BunnyTokenSigner {
  signEmbedToken(input: { securityKey: string; videoId: string; expires: number }): string;
  signHlsPlaylistUrl(input: {
    securityKey: string;
    cdnHostname: string;
    videoId: string;
    expires: number;
  }): string;
}

export interface StorageReferenceRepository {
  readInventory(tenantId: string): Promise<StorageReferenceInventory>;
}

/** `getObject` and `head` answer `not_found` only when the storage says the object does not exist; any other failure is another code. */
export interface StorageProvider {
  list(input: StorageListInput): Promise<Result<StorageListPage, AppError>>;
  getObject(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    deadlineMs?: number;
  }, options: { maxBytes: number; range?: boolean }): Promise<Result<Uint8Array, AppError>>;
  /** The entity tag must come from the response that carried the bytes, or a later metadata request could vouch for other bytes. */
  getObjectVersion?(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    deadlineMs?: number;
  }, options: { maxBytes: number }): Promise<Result<{ bytes: Uint8Array; etag: string | null }, AppError>>;
  putObject(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    body: Uint8Array;
    contentType: string;
    /** Stored with the object; a read falls back to it when the provider applies no response override the read was signed with. */
    contentDisposition?: string;
    deadlineMs?: number;
  }): Promise<Result<void, AppError>>;
  objectUrl(configuration: ResolvedStorageConfiguration, key: string): URL;
  probe(
    input: ResolvedStorageConfiguration,
    corsOrigins?: string[] | undefined,
  ): Promise<Result<ProviderDiagnostic, AppError>>;
  probeCors(
    input: ResolvedStorageConfiguration,
    origins: string[],
  ): Promise<StorageCorsProbeResult[]>;
  /** With `contentLength`, the signature covers it, so the storage refuses a body of any other size. */
  presignPut(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    expiresInSeconds: number;
    contentLength?: number;
  }): Result<string, AppError>;
  presignGet(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    expiresInSeconds: number;
  }): Result<string, AppError>;
  /** `deadlineMs` bounds the whole request, the lookup of the endpoint's address included. */
  delete(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    deadlineMs?: number;
  }): Promise<Result<{ deleted: true }, AppError>>;
  head(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    deadlineMs?: number;
  }): Promise<Result<{ sizeBytes: number; etag?: string }, AppError>>;
  /**
   * A server-side copy of `sourceKey` to `key` in the configured bucket; no byte passes through the server. The copy's
   * metadata is replaced with the server's own (octet-stream, attachment, no-store), so nothing a writer of the source
   * set survives. `not_found` only when the source does not exist, and a definite failure (`storageFailureIsDefinite`)
   * when the provider refused the copy, a source that no longer has `sourceEtag` included; after any other failure the
   * destination may still appear later.
   */
  copyObject(input: { configuration: ResolvedStorageConfiguration; sourceKey: string; sourceEtag?: string; key: string; deadlineMs: number }): Promise<Result<void, AppError>>;
  /**
   * Streams the object through SHA-256 without buffering it, refusing one larger than `maxBytes`, and answers its
   * digest, its size and its first `headBytes` bytes. An object that cannot be the one asked for (empty, larger than
   * `maxBytes`, longer than its stated length) is a definite failure (`storageFailureIsDefinite`).
   */
  digestObject(input: {
    url: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    deadlineMs: number;
  }, options: { maxBytes: number; headBytes: number }): Promise<Result<{ sha256: string; sizeBytes: number; head: Uint8Array }, AppError>>;
  healthcheck(input: { tenantId: string }): Promise<Result<{ healthy: true }, AppError>>;
  test(input: {
    tenantId: string;
    corsOrigins?: string[] | undefined;
  }): Promise<Result<ProviderDiagnostic, AppError>>;
}

export interface StorageCorsCache {
  read(tenantId: string): Promise<StorageCorsCacheEntry | null>;
  write(tenantId: string, entry: StorageCorsCacheEntry): Promise<void>;
}

export interface ProductPriceRepository {
  listByProduct(tenantId: string, productId: string): Promise<ProductPrice[]>;
  listActiveByProducts(tenantId: string, productIds: string[]): Promise<ProductPrice[]>;
  findById(tenantId: string, id: string): Promise<ProductPrice | null>;
  create(tenantId: string, price: ProductPrice): Promise<void>;
  setActive(tenantId: string, id: string, active: boolean): Promise<ProductPrice | null>;
}

export interface OrderListQuery {
  source?: string;
  sourceMatch?: 'exact';
  mode?: 'live' | 'test';
  status?: OrderStatus;
  productId?: string;
  kind?: PriceKind;
  couponId?: string;
  fulfilmentStatus?: FulfilmentStatus;
  search?: string;
  invoice?: OrderInvoiceFilter;
  billing?: OrderBillingFilter;
  invoiceRequested?: OrderInvoiceRequestedFilter;
  sortBy?: OrderSortField;
  sortDirection?: OrderSortDirection;
  page: number;
  pageSize: number;
}

export interface OrderRepository {
  completeTestCheckout(tenantId: string, order: Order): Promise<Order | null>;
  create(tenantId: string, order: Order): Promise<void>;
  list(tenantId: string, query: OrderListQuery): Promise<{ orders: OrderListItem[]; total: number; sources?: string[] }>;
  listAll?(tenantId: string, query: Omit<OrderListQuery, 'page' | 'pageSize'>): Promise<OrderListItem[]>;
  listForMember?(tenantId: string, memberId: string): Promise<Array<Order & Pick<OrderListItem, 'billingCorrection'>>>;
  listBillingForMember?(
    tenantId: string,
    memberId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    orders: Array<{
      id: string;
      createdAt: string;
      billing: BillingData | null;
      invoice: Pick<Invoice, 'id' | 'status' | 'provider'> | null;
    }>;
    total: number;
  }>;
  revenueSince(tenantId: string, sinceIso: string): Promise<Array<{ currency: string; amountCents: number }>>;
  countSince(tenantId: string, sinceIso: string): Promise<number>;
  listPaidWithoutGrant(
    tenantId: string,
    query: { paidBefore: string; limit: number },
  ): Promise<PaidWithoutGrantRow[]>;
}

export interface MemberOrderListReader {
  listForMember(tenantId: string, memberId: string): Promise<OrderListItem[]>;
}

export interface OrderDetailRepository {
  findById(tenantId: string, id: string): Promise<OrderListItem | null>;
}

export type OrderSettlement = Pick<Order, 'amountCents' | 'currency' | 'couponId' | 'discountCents'> & {
  billing: NonNullable<Order['billing']> | null;
  invoiceRequested: boolean | null;
};

export interface PaymentRefundRepository {
  findOrderByProviderObjectIds(
    tenantId: string,
    providerObjectIds: Record<string, string>,
    mode?: StripeMode,
    provider?: Order['provider'],
  ): Promise<Order | null>;
  findLatestSubscriptionOrder(tenantId: string, providerSubscriptionId: string, mode?: StripeMode, exceptInvoiceId?: string): Promise<Order | null>;
  hasOtherFailedSubscriptionInvoice(tenantId: string, providerSubscriptionId: string, mode: StripeMode, paidInvoiceId: string): Promise<boolean>;
  listAccessRetainingOrdersForMemberProduct(
    tenantId: string,
    memberId: string,
    productId: string,
  ): Promise<Order[]>;
  markOrderRefunded(tenantId: string, orderId: string): Promise<Order | null>;
  markOrderPartiallyRefunded(tenantId: string, orderId: string): Promise<Order | null>;
  markOrderPaid(tenantId: string, orderId: string, references: { paymentIntent?: string; charge?: string }, paidAt: string, settlement: OrderSettlement): Promise<Order | null>;
  attachPaymentReferences(tenantId: string, orderId: string, references: { paymentIntent?: string; charge?: string }): Promise<void>;
  revokeTransferredAccess(
    tenantId: string,
    input: { originMemberId: string; productId: string; mode: StripeMode; at: string; keep: number },
  ): Promise<number>;
}

export interface MemberSubscriptionRepository {
  findById(tenantId: string, id: string): Promise<MemberSubscription | null>;
  findByProviderSubscriptionId(
    tenantId: string,
    providerSubscriptionId: string,
  ): Promise<MemberSubscription | null>;
  listKnownProviderSubscriptionIds(
    tenantId: string,
    providerSubscriptionIds: readonly string[],
  ): Promise<string[]>;
  listForMember(tenantId: string, memberId: string): Promise<MemberSubscription[]>;
  create(tenantId: string, subscription: MemberSubscription): Promise<void>;
  update(tenantId: string, subscription: MemberSubscription, changeId?: string): Promise<MemberSubscription | null>;
  countActive(tenantId: string, now: string): Promise<number>;
}

export type PaymentEventClaim = 'claimed' | 'processed' | 'in_progress';

export interface ProcessedPaymentEventRepository {
  /**
   * Wins the event for this worker, or reports why it could not: another worker still holds the
   * lease (`in_progress`, so the sender should retry) or the effects already committed
   * (`processed`). An expired processing lease can be reclaimed so a worker that dies mid-effect
   * does not strand the event.
   */
  claim(
    tenantId: string,
    event: ProcessedPaymentEvent,
    lease: { workerId: string; now: string; leaseExpiresAt: string },
  ): Promise<PaymentEventClaim>;
  finalize(
    tenantId: string,
    eventId: string,
    workerId: string,
    now: () => string,
  ): Promise<void>;
  /** Undoes a claim whose effects did not apply, so a later redelivery can reprocess it. */
  release(tenantId: string, eventId: string, workerId: string): Promise<void>;
}

export interface PaymentEventRejectionRepository {
  record(
    tenantId: string,
    rejection: Pick<PaymentEventRejection, 'eventId' | 'eventType' | 'checkoutSessionId' | 'reasonCode' | 'reasonMessage'> & { seenAt: string },
  ): Promise<PaymentEventRejection>;
  recordSourceRefusal(
    tenantId: string,
    rejection: Pick<PaymentEventRejection, 'eventId' | 'eventType' | 'checkoutSessionId' | 'reasonCode' | 'reasonMessage'> & { seenAt: string },
    mode: StripeMode,
  ): Promise<void>;
  resolve(tenantId: string, eventId: string, resolvedAt: string, reason?: { reasonMessage: string }): Promise<void>;
  listUnresolved(tenantId: string, limit: number): Promise<PaymentEventRejection[]>;
}

export interface ListLayoutRepository {
  get(tenantId: string, userId: string, listId: ListLayoutId): Promise<ListLayout | null>;
  put(tenantId: string, userId: string, listId: ListLayoutId, layout: ListLayout): Promise<void>;
  delete(tenantId: string, userId: string, listId: ListLayoutId): Promise<void>;
}

/** Generates and hashes tenant API-key secrets; kept behind a port for deterministic tests. */
export interface ApiKeyCrypto {
  generateSecret(): string;
  hash(secret: string): string;
}

export interface PurchaseRepository {
  createMemberGrant(input: {
    tenantId: string;
    userId: string;
    email: string;
    memberId: string;
    grantId: string;
    productId: string;
    createdAt: string;
  }): Promise<{ member: Member; grantCreated: boolean }>;
}

export interface EmailPort {
  send(message: { to: string; headers?: Record<string, string>; messageId?: string; disableProviderRetries?: boolean } & EmailMessage): Promise<Result<{ messageId: string }, EmailSendError>>;
  healthcheck(): Promise<Result<{ healthy: true }, AppError>>;
  test(): Promise<Result<ProviderDiagnostic, AppError>>;
}

export interface TransactionalEmailSender {
  send(message: {
    tenantId: string | null;
    to: string;
    headers?: Record<string, string>;
    messageId?: string;
    tenantTransportRequired?: boolean;
    disableProviderRetries?: boolean;
    forcePlatformTransport?: boolean;
    canSubmit?: () => boolean;
    /** Sign-in mail must keep working after the lifetime starter pool is spent, so it is never charged to it. */
    unmeteredPlatformSend?: boolean;
  } & EmailMessage): Promise<Result<{ messageId: string; transport: TransactionalEmailTransport }, EmailSendError>>;
}

export interface TransactionalEmailTransportResolver {
  resolve(tenantId: string, bundle?: EmailTransportBundle): Promise<EmailPort | null>;
}

export interface EmailIntegrationTransportResolver {
  resolve(tenantId: string, transport: EmailIntegrationTransport): Promise<EmailPort | null>;
  resolveFirst(tenantId: string): Promise<{ outcome: 'selected'; transport: TransactionalEmailTransport; email: EmailPort } | { outcome: 'workspace_empty' | 'blocked' }>;
}

export interface PlatformTransactionalPool {
  usage(tenantId: string): Promise<{ sent: number; reserved: number }>;
  reserve(tenantId: string, limit: number): Promise<boolean>;
  settle(tenantId: string, successful: boolean): Promise<void>;
  recordCapExemptSend(tenantId: string): Promise<void>;
}

export interface EmailEventRepository {
  append(tenantId: string, event: EmailEvent): Promise<void>;
  purgeEngagement(tenantId: string, olderThan: string): Promise<number>;
  scrubEngagementPayloads(tenantId: string, limit: number): Promise<number>;
  listByRef(tenantId: string, mailKind: EmailEventMailKind, refId: string): Promise<EmailEvent[]>;
  listByEmailAcrossKinds(tenantId: string, email: string): Promise<EmailEvent[]>;
  reputationCounts(
    tenantId: string,
    window: { since: string; until: string },
  ): Promise<EmailReputationCounts>;
}

export interface EmailSendRepository {
  listPage(
    tenantId: string,
    query: EmailSendListQuery,
  ): Promise<{ sends: EmailSendProjection[]; nextCursor: string | null }>;
  findById(
    tenantId: string,
    kind: EmailEventMailKind,
    id: string,
    context?: EmailSendPersonContext,
  ): Promise<EmailSendProjection | null>;
  listByEmailAcrossKinds(tenantId: string, email: string): Promise<EmailSendProjection[]>;
  listForMember(tenantId: string, input: { memberId: string; email: string }): Promise<EmailSendProjection[]>;
}

export interface EmailOutboxItem {
  createdAt?: string;
  cleanThroughAttempt?: number | null;
  id: string;
  tenantId: string | null;
  to: string;
  payload: unknown;
  attempts: number;
  sesMessageId: string | null;
  transport: TransactionalEmailTransport | null;
  deliveryStatus: 'delivered' | 'bounced' | 'complained' | null;
  deliveryOccurredAt: string | null;
  sourceApp: string | null;
  tenantTransportRequired: boolean;
}

export interface EmailSendOwner {
  memberId: string | null;
  contactId: string | null;
}

export interface EmailOutboxEnqueueInput {
  owner: EmailSendOwner | { addressHmac: string };
  id: string;
  tenantId: string | null;
  to: string;
  payload: EmailOutboxPayload;
  now: string;
  sourceApp?: string | null;
  tenantTransportRequired?: boolean;
  onConflict?: 'keep-existing';
}

export interface EmailOutboxDeferral {
  tenantId: string;
  tenantTransportRequired?: boolean;
}

export interface EmailOutboxRepository {
  deferTenant(tenantId: string, input: { now: string; nextAttemptAt: string; attemptsCap: number; tenantTransportRequired?: boolean }): Promise<void>;
  enqueue(input: EmailOutboxEnqueueInput): Promise<Result<{ id: string }, AppError>>;
  claimBatch(input: { now: string; limit: number; attemptsCap: number; runId: string; excludedRoutes?: EmailOutboxDeferral[]; excludedIds?: string[]; onTerminal?: (row: { id: string; attempts: number }) => void }): Promise<Result<EmailOutboxItem[], AppError>>;
  markSent(input: { id: string; sentAt: string; sesMessageId: string; transport: TransactionalEmailTransport; runId: string; claimedAttempts?: number; cleanThroughAttempt?: number | null }): Promise<Result<void, AppError>>;
  markFailed(input: { id: string; attempts: number; nextAttemptAt: string; failedAt: string; error: string; errorCode: AppError['code']; transport: TransactionalEmailTransport | null; runId: string; retryable?: boolean; cleanThroughAttempt?: number | null; failureKind?: EmailSendFailure['kind'] }): Promise<Result<{ applied: boolean; redacted: boolean; firstBlocked?: boolean }, AppError>>;
  correlateBySesMessageId?(tenantId: string, sesMessageId: string, hmac?: EmailHmac): Promise<(EmailOutboxItem & { redacted?: boolean }) | null>;
  markDelivery?(input: {
    tenantId: string;
    id: string;
    status: 'delivered' | 'bounced' | 'complained';
    occurredAt: string;
    event: EmailEvent;
  }): Promise<Result<void, AppError>>;
  hasPendingForTenant?(tenantId: string): Promise<boolean>;
}

export interface PlatformAuthSendLog {
  queue(input: { id: string; tenantId: string; to: string; kind: RedactedAuthEmailKind; authUserId?: string | null; now: string }): Promise<Result<void, AppError>>;
  settle(input: {
    id: string;
    tenantId: string;
    at: string;
    outcome: Result<{ messageId: string }, AppError>;
  }): Promise<Result<void, AppError>>;
}

export interface EnrollmentEmailOutboxRepository extends EmailOutboxRepository {
  hasPurchaseConfirmation(tenantId: string, input: { orderId: string; outboxId: string }): Promise<boolean>;
}

export interface EnrollmentTransactionPort {
  run<T>(operation: (deps: { members: MemberRepository; grants: ProductGrantRepository; emailOutbox: EnrollmentEmailOutboxRepository }) => Promise<Result<T, AppError>>, tenantId?: string): Promise<Result<T, AppError>>;
}

export interface CheckoutConsentJob {
  tenantId: string;
  checkoutSessionId: string;
  webhookEventId: string;
  captureId: string;
  email: string;
  orderId: string;
  productId: string;
  reason: string;
  createdAt: string;
  completedAt: string | null;
}

export interface CheckoutConsentJobRepository {
  enqueue(tenantId: string, job: CheckoutConsentJob): Promise<void>;
  lockPending(tenantId: string, checkoutSessionId: string): Promise<CheckoutConsentJob | null>;
  complete(tenantId: string, checkoutSessionId: string, completedAt: string): Promise<void>;
}

export interface PurchaseSmokeRefundAdvance {
  orderId: string;
  status: 'partially_refunded' | 'refunded';
}

export interface PurchaseSmokeAccessEvidence {
  orderId: string;
  grantId: string;
  productId: string;
}

export interface PurchaseSmokeEventRepository {
  hasCheckout(tenantId: string, sessionId: string): Promise<boolean>;
  recordAppliedEvent(tenantId: string, sessionId: string, receipt: PurchaseSmokeReceipt, refundAdvance?: PurchaseSmokeRefundAdvance, accessEvidence?: PurchaseSmokeAccessEvidence): Promise<void>;
}

export interface PaymentTransactionPort {
  /** Every payment projection write of one webhook branch commits together or not at all. */
  run<T>(
    operation: (deps: {
      members: MemberRepository;
      grants: ProductGrantRepository;
      orders: OrderRepository;
      subscriptions: MemberSubscriptionRepository;
      paymentRefunds: PaymentRefundRepository;
      couponRedemptions: CouponRedemptionRepository;
      emailOutbox: EmailOutboxRepository;
      autoInvoiceJobs: AutoInvoiceJobRepository;
      orderRefundJobs: OrderRefundJobRepository;
      orderStaffRefunds?: Pick<OrderStaffRefundRepository, 'noteChargeRefunded' | 'applyExternalRefundFulfilment'>;
      externalRefundReviewReaders?: {
        tenants: Pick<TenantRepository, 'findSettings'>;
        tenantAccess: Pick<TenantAccessReader, 'listStaffForTenant'>;
        tenantDomains: Pick<TenantDomainRepository, 'listByTenant'>;
        surfaceAssignments: Pick<SurfaceAssignmentRepository, 'listByTenant'>;
      };
      checkoutConsentJobs: CheckoutConsentJobRepository;
      checkoutSnapshots?: Omit<CheckoutSnapshotRepository, 'markProviderPending'>;
      webhookReads?: StripeWebhookTenantReaders & {
        prices: ProductPriceRepository;
        products: ProductRepository;
        coupons: CouponRepository;
        couponCheckoutSessions: CouponCheckoutSessionRepository;
        priceHistory: ProductPriceHistoryRepository;
        marketing: { definitions: ConsentDefinitionRepository };
      };
      consentTransaction: PaymentTransactionPort;
      consents: TermsConsentRepository;
      checkoutConsentCaptures?: CheckoutConsentCaptureRepository;
      marketingConsents: MarketingConsentRepository;
      confirmations: ConsentConfirmationTokenRepository;
      processedPaymentEvents: ProcessedPaymentEventRepository;
      purchaseSmoke?: PurchaseSmokeEventRepository;
      enrollmentTransaction: EnrollmentTransactionPort;
      stock?: StockRepository;
      freeCheckoutFulfilments: Pick<FreeCheckoutFulfilmentRepository, 'lockStatus'>;
    }) => Promise<Result<T, AppError>>,
    tenantId?: string,
  ): Promise<Result<T, AppError>>;
}

/**
 * Dev-only sink so tests and the CLI can read magic links without a mailer.
 * @public
 */
export interface DevMagicLink {
  email: string;
  url: string;
  token: string;
}

export interface DevMagicLinkReader {
  findByEmail(email: string): Promise<DevMagicLink | null>;
}

/** @public */
export interface DevEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  messageId: string | null;
  createdAt: string;
}

export interface DevEmailReader {
  findByRecipient(to: string): Promise<DevEmail | null>;
}

/** Dev-only: the sinks are scratch space, so a fresh boot starts from an empty one. */
export interface DevSinkPurge {
  purge(): Promise<{ magicLinks: number; emails: number }>;
}

interface DnsPendingDomain {
  provider: 'dns';
  ownershipToken: string;
}

export interface TenantDomainRepository {
  withHostLock<T>(domain: string, operation: (repository: TenantDomainRepository, events: TenantDomainEventRepository) => Promise<T>, commit?: (result: T) => boolean): Promise<T>;
  findByDomain(domain: string): Promise<TenantDomain | null>;
  findAnyByDomain(domain: string): Promise<TenantDomain | null>;
  listVerifiedDomains(): Promise<TenantDomain[]>;
  listByTenant(tenantId: string): Promise<TenantDomain[]>;
  insert(tenantId: string, domain: TenantDomain, expiry?: { at: string; eventId: string }): Promise<TenantDomain | null>;
  expirePending(tenantId: string, id: string, change: { at: string; eventId: string }): Promise<boolean>;
  listExpiredPending(at: string, limit: number): Promise<TenantDomain[]>;
  listExpiredDomains(tenantId: string, limit: number): Promise<string[]>;
  patch(
    tenantId: string,
    id: string,
    patch: {
      providerVerified?: boolean;
      verification?: DnsRecord[];
      records?: DomainDnsRecord[];
      verifiedAt?: string | null;
      lastCheckedAt?: string | null;
      lastError?: string | null;
      ownershipVerifiedAt?: string | null;
      routingVerifiedAt?: string | null;
    },
    expected?: DnsPendingDomain,
  ): Promise<TenantDomain | null>;
  /**
   * Flips an unverified row and returns it, or `null` when another check won the
   * race, so exactly one verification lands in the audit trail and the inbox.
   */
  markVerified(
    tenantId: string,
    id: string,
    patch: {
      verification: DnsRecord[];
      records: DomainDnsRecord[];
      providerVerified: boolean;
      verifiedAt: string;
      lastCheckedAt: string;
      lastError: null;
      ownershipVerifiedAt?: string;
      routingVerifiedAt?: string;
    },
    event: Pick<TenantDomainEventInput, 'id' | 'actorUserId'>,
    expected?: DnsPendingDomain,
  ): Promise<TenantDomain | null>;
  remove(
    tenantId: string,
    id: string,
    change?: { id: string; actorUserId: string | null; at: string },
  ): Promise<boolean>;
  /** One row per tenant per pass keeps a tenant with three pending domains from starving the rest. */
  listOldestPendingPerTenant(limit: number, providers?: TenantDomainProvider[], at?: string): Promise<TenantDomain[]>;
}

export interface TenantDomainEventInput {
  id: string;
  tenantId: string;
  domain: string;
  kind: TenantDomainEventKind;
  actorUserId: string | null;
  detail: string | null;
  at: string;
}

/**
 * Append-only: the domain trail is evidence and is never updated or deleted. It is
 * read by the platform operator over SQL, so the port stays write-only.
 */
export interface TenantDomainEventRepository {
  append(tenantId: string, event: TenantDomainEventInput): Promise<void>;
}

export interface DomainProvisionState {
  records: DomainDnsRecord[];
  verified: boolean;
  misconfigured: boolean;
  verification: DnsRecord[];
  dnsProof?: { ownership: boolean; routing: boolean; pendingMessage: string | null };
}

/**
 * One `signal` covers every call a caller makes, so a request that fans out to
 * several provider calls still fits inside one serverless invocation.
 */
interface DomainProvisionerCall {
  signal?: AbortSignal | undefined;
  ownershipToken?: string;
}

/** A manual implementation is always available, so no deployment needs a platform account. */
export interface DomainProvisioner {
  readonly provider: TenantDomainProvider;
  add(
    domain: string,
    options?: DomainProvisionerCall & { gitBranch?: string; reuseExpiredAttachment?: boolean },
  ): Promise<Result<{ verification: DnsRecord[]; records: DomainDnsRecord[]; verified: boolean; ownershipToken?: string; attachmentCreated?: boolean }, AppError>>;
  status(
    domain: string,
    options?: DomainProvisionerCall,
  ): Promise<Result<DomainProvisionState, AppError>>;
  verify(
    domain: string,
    options?: DomainProvisionerCall,
  ): Promise<Result<DomainProvisionState, AppError>>;
  remove(domain: string, options?: DomainProvisionerCall): Promise<Result<void, AppError>>;
  readonly reaches?: (domain: string, options?: Pick<DomainProvisionerCall, 'signal'>) => Promise<Result<boolean, AppError>>;
}

export interface OnboardingWorkspaceSignals {
  hasCourse: boolean;
  hasLesson: boolean;
  hasPublishedProduct: boolean;
  hasProductWithActivePrice: boolean;
  hasMember: boolean;
  dismissedAt: string | null;
}

/** The only persisted onboarding state; every checklist step is recomputed on read. */
export interface OnboardingStateRepository {
  findDismissedAt(tenantId: string): Promise<string | null>;
  findSignals?(tenantId: string): Promise<OnboardingWorkspaceSignals>;
  dismiss(tenantId: string, dismissedAt: string): Promise<void>;
}

/** @public */
export type TenantLookup = { tenantId: string } | { tenantSlug: string };

export type TenantSettingsPatch = Partial<Omit<TenantSettings, 'shippingRates'>> & { shippingRates?: ShippingRate[] };

export interface LockedWorkspaceReader {
  listSurfaceAssignments(tenantId: string): Promise<SurfaceAssignment[]>;
  findSpace(tenantId: string, spaceId: string): Promise<Space | null>;
  firstDestinationChoiceSaleDate(tenantId: string): Promise<string | null>;
}

export interface TenantRepository {
  findById(tenantId: string): Promise<Tenant | null>;
  findBySlug(slug: string): Promise<Tenant | null>;
  findSole(): Promise<Tenant | null>;
  findSettings(tenantId: string): Promise<TenantSettings | null>;
  /**
   * `change` sees the row-locked settings and returns only the fields to write, so a concurrent write is never overwritten with stale values.
   * `locked` reads on the connection that holds the row lock; any other repository would wait for a second one from the same pool.
   */
  changeSettings(
    tenantId: string,
    change: (current: TenantSettings, locked: LockedWorkspaceReader) => Promise<Result<TenantSettingsPatch, AppError>>,
  ): Promise<Result<TenantSettings, AppError> | null>;
  createTenantWithOwnerGrant(
    input: {
      tenant: { id: string; slug: string; name: string; createdAt: string; defaultLanguage?: Language };
      provisionAudit?: TenantAuditEventInput;
      ownerGrant: {
        id: string;
        userId: string;
        staffRole: Extract<StaffRole, 'owner'>;
      };
    },
    options?: { requireEmpty: boolean; idempotentOwner?: boolean },
  ): Promise<Tenant | null>;
  hasAny(): Promise<boolean>;
}

export interface TenantDirectory {
  listAll(): Promise<Tenant[]>;
}

/** Append-only: consent records are audit evidence and are never updated or deleted. */
export interface TermsConsentRepository {
  record(tenantId: string, consent: TermsConsent): Promise<void>;
  listByEmail(tenantId: string, email: string): Promise<TermsConsent[]>;
}

export interface MarketingConsentRepository {
  record(tenantId: string, consent: MarketingConsent, confirmation?: ConsentConfirmationToken): Promise<void>;
  listByEmail(tenantId: string, email: string, definitionId?: string): Promise<MarketingConsent[]>;
  latestByEmail(tenantId: string, email: string, definitionId: string): Promise<MarketingConsent | null>;
  findById(tenantId: string, consentId: string): Promise<MarketingConsent | null>;
  purgeStalePending(tenantId: string, olderThan: string, doubleOptInDefinitionIds: string[], now: string): Promise<number>;
}

export interface ConsentEvidenceRetentionRepository {
  listExpiredTenantIds(retentionStartedBefore: string): Promise<string[]>;
  purgeExpired(
    tenantId: string,
    retentionStartedBefore: string,
    options: { batchSize: number; deadlineMs: number; now: string },
  ): Promise<number>;
}

export interface TenantDocumentRepository {
  create(tenantId: string, document: TenantDocument, draft: TenantDocumentVersion): Promise<void>;
  findById(tenantId: string, documentId: string): Promise<TenantDocument | null>;
  list(tenantId: string): Promise<TenantDocument[]>;
  listVersions(tenantId: string, documentId: string): Promise<TenantDocumentVersion[]>;
  saveDraft(
    tenantId: string,
    documentId: string,
    change: Pick<TenantDocument, 'title' | 'updatedAt'>,
    draft: Pick<TenantDocumentVersion, 'id' | 'content' | 'createdAt' | 'createdBy'>,
  ): Promise<TenantDocumentVersion | null>;
  publishDraft(tenantId: string, documentId: string, publishedAt: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null>;
  findPublishedVersionById(tenantId: string, versionId: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null>;
  findLatestPublished(tenantId: string, slug: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null>;
  findPublishedVersion(tenantId: string, slug: string, version: number): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null>;
}

export interface ConsentConfirmationTokenRepository {
  create(tenantId: string, token: ConsentConfirmationToken): Promise<void>;
  findByToken(tenantId: string, token: string): Promise<ConsentConfirmationToken | null>;
  consume(tenantId: string, token: string, usedAt: string): Promise<ConsentConfirmationToken | null>;
}

export interface MarketingAudienceMember {
  memberId: string;
  email: string;
  displayName: string | null;
  productIds: string[];
}

export interface MarketingAudienceRepository {
  snapshot(tenantId: string, input: {
    definitionId: string;
    productIds: string[];
  }): Promise<{ maxMemberId: string | null; count: number }>;
  fetchEligibleBatch(tenantId: string, input: {
    definitionId: string;
    productIds: string[];
    afterMemberId: string | null;
    maxMemberId: string;
    limit: number;
  }): Promise<MarketingAudienceMember[]>;
}

export interface ConsentDefinitionRepository {
  create(tenantId: string, definition: ConsentDefinition, version: ConsentDefinitionVersion): Promise<void>;
  findById(tenantId: string, definitionId: string): Promise<ConsentDefinition | null>;
  list(tenantId: string, status?: ConsentDefinition['status']): Promise<ConsentDefinition[]>;
  update(
    tenantId: string,
    definitionId: string,
    change: Pick<ConsentDefinition, 'doubleOptIn' | 'documentRef' | 'status' | 'updatedAt'> & { footerLabel: string | null },
    wording: Pick<ConsentDefinitionVersion, 'id' | 'label' | 'createdAt' | 'createdBy'>,
  ): Promise<Result<{ definition: ConsentDefinition; versions: ConsentDefinitionVersion[] }, AppError>>;
  listVersions(tenantId: string, definitionId: string): Promise<ConsentDefinitionVersion[]>;
}

export type CampaignReadState = Pick<Campaign, 'status' | 'sendAt' | 'audienceVersion' | 'consentDefinitionId' | 'audienceFilter'> & { runNumber: number };
export type CampaignTransitionChanges = Pick<Campaign, 'status'> & Partial<Omit<Campaign, 'id' | 'tenantId'>>;
export type CampaignContentChanges = Partial<Pick<Campaign,
  | 'name' | 'subject' | 'bodyHtml' | 'bodySource' | 'bodyText' | 'replyTo' | 'layoutId' | 'consentDefinitionId'
  | 'audienceFilter' | 'audienceVersion' | 'audience' | 'audienceSnapshotId' | 'snapshotMaxContactId' | 'cursorContactId'
  | 'candidateCount' | 'toSend' | 'skipped'
>>;

export interface CampaignRepository {
  addDeliveryCounts(tenantId: string, campaignId: string, counts: { sent: number; failed: number; skipped?: number; errors?: number }): Promise<void>;
  create(tenantId: string, campaign: Campaign): Promise<void>;
  findById(tenantId: string, campaignId: string): Promise<Campaign | null>;
  list(tenantId: string): Promise<Campaign[]>;
  deleteDraft(tenantId: string, campaignId: string): Promise<boolean>;
  transition(tenantId: string, campaignId: string, read: CampaignReadState, changes: CampaignTransitionChanges): Promise<Campaign | null>;
  updateContent(tenantId: string, campaignId: string, changes: CampaignContentChanges): Promise<Campaign | null>;
  findRunNumber(tenantId: string, campaignId: string): Promise<number | null>;
  pauseRunning(tenantId: string, campaignId: string, pausedReason: string, decidedFor: { workerId: string } | { runNumber: number }): Promise<void>;
  releaseLease(tenantId: string, campaignId: string, input: { workerId: string; lockedUntil: string }): Promise<boolean>;
  releaseStoppedLease(tenantId: string, campaignId: string, workerId: string): Promise<void>;
  finish(tenantId: string, campaignId: string, input: { workerId: string; finishedAt: string }): Promise<boolean>;
  acquireLease(
    tenantId: string,
    campaignId: string,
    input: { workerId: string; now: string; lockedUntil: string },
  ): Promise<boolean>;
  advanceCursor(
    tenantId: string,
    campaignId: string,
    input: { cursorMemberId?: string; cursorContactId?: string; skippedDelta?: number; sentDelta: number; failedDelta: number; lease?: { workerId: string; now: string } },
  ): Promise<Campaign | null>;
}

export interface MarketingJobRepository {
  listRunnableCampaigns(now: string): Promise<Array<{ tenantId: string; campaignId: string }>>;
  listRetentionTenantIds(): Promise<string[]>;
  listSesIdentityRefreshTenantIds(checkedBefore: string, retryableAt: string): Promise<string[]>;
  listSesTenantIds(checkedBefore: string, retryableAt: string): Promise<string[]>;
}

export interface SesMaintenanceBackoffRepository {
  countAttempts(tenantId: string): Promise<number>;
  defer(tenantId: string, input: { attempts: number; retryAt: string }): Promise<void>;
  clear(tenantId: string): Promise<void>;
}

export interface EmailLayoutRepository {
  create(tenantId: string, layout: EmailLayout): Promise<void>;
  findById(tenantId: string, layoutId: string): Promise<EmailLayout | null>;
  list(tenantId: string): Promise<EmailLayout[]>;
  update(tenantId: string, layout: EmailLayout): Promise<EmailLayout | null>;
}

export interface CampaignSendRepository {
  results(tenantId: string, campaignIds: string[]): Promise<Map<string, CampaignResults>>;
  progressStats(tenantId: string, campaignIds: string[]): Promise<Map<string, { queued: number; unresolved: number }>>;
  claimRecipient(tenantId: string, send: CampaignSend, events?: EmailEvent[], hmac?: EmailHmac): Promise<boolean>;
  recordPreparation(tenantId: string, sendId: string, preparation: { unsubscribeTokenId: string; subject?: string }, events?: EmailEvent[]): Promise<void>;
  findById(tenantId: string, sendId: string, hmac?: EmailHmac): Promise<(CampaignSend & { redacted?: boolean }) | null>;
  isErasedForDispatch(tenantId: string, sendId: string): Promise<boolean>;
  findForApi(tenantId: string, sendId: string, hmac: EmailHmac): Promise<MarketingMessageDto | null>;
  update(tenantId: string, send: CampaignSend, events?: EmailEvent[]): Promise<CampaignSend | null>;
  correlateBySesMessageId(tenantId: string, sesMessageId: string, hmac?: EmailHmac): Promise<(CampaignSend & { redacted?: boolean }) | null>;
  listByCampaign(tenantId: string, campaignId: string): Promise<CampaignSend[]>;
  listAll(tenantId: string): Promise<CampaignSend[]>;
  engagementStats(
    tenantId: string,
    campaignIds: string[],
  ): Promise<Map<string, CampaignEngagementStats>>;
  listPage(tenantId: string, query: {
    campaignId?: string;
    email?: string;
    status?: CampaignSend['status'];
    cursor?: string;
    limit: number;
  }, hmac: EmailHmac): Promise<{ sends: MarketingMessageDto[]; nextCursor: string | null }>;
  hasPendingByCampaign(tenantId: string, campaignId: string, input?: { uncertainBefore?: string }): Promise<boolean>;
  pseudonymizeMember(tenantId: string, input: { memberId: string; email: string; tombstoneEmail: string }): Promise<number>;
  ageOutRenderedBodies(tenantId: string, olderThan: string, purgedAt: string): Promise<number>;
}

export interface SuppressionRepository {
  isErased(tenantId: string, input: { email: string; emailHmac: string; memberId?: string | null; contactId?: string | null }): Promise<boolean>;
  record(
    tenantId: string,
    suppression: Suppression,
    event?: EmailEvent,
    subject?: { memberId?: string | null; campaignSendId?: string | null },
  ): Promise<boolean>;
  findActive(tenantId: string, emailHmac: string): Promise<Suppression | null>;
  isSuppressed(tenantId: string, emailHmac: string): Promise<boolean>;
  lift(tenantId: string, suppression: Suppression): Promise<Suppression | null>;
  findById(tenantId: string, suppressionId: string): Promise<Suppression | null>;
  list(tenantId: string, query: { emailHmac?: string; cursor?: string; limit: number }): Promise<{ suppressions: Suppression[]; nextCursor: string | null }>;
}

export interface UnsubscribeTokenRepository {
  create(tenantId: string, token: UnsubscribeToken): Promise<void>;
  findByToken(tenantId: string, token: string): Promise<UnsubscribeToken | null>;
  consume(
    tenantId: string,
    token: string,
    usedAt: string,
    event?: EmailEvent,
  ): Promise<{ token: UnsubscribeToken; newlyUsed: boolean } | null>;
}

export interface TenantSesVerificationExpectation {
  source: EmailTransportSource;
  sesStateFingerprint: string;
  identity: string | null;
  fromAddress: string | null;
  configurationSet?: string | null;
  snsTopicArn?: string | null;
  requireOrganizationOwnerUserId?: string;
}

export type TenantSesQuota = Pick<TenantSesSettings,
  'quotaRatePerSec' | 'quotaDaily' | 'quotaSentLast24Hours' | 'quotaRefreshedAt' | 'inSandbox'>;

export type TenantSesQuotaExpectation = Omit<TenantSesVerificationExpectation, 'sesStateFingerprint' | 'requireOrganizationOwnerUserId'> & {
  sesStateFingerprint: string | undefined;
};

export interface TenantSesSettingsRepository {
  findByTenant(tenantId: string): Promise<TenantSesSettings | null>;
  findByWebhookToken(webhookToken: string): Promise<TenantSesSettings | null>;
  upsert(tenantId: string, settings: TenantSesSettings): Promise<TenantSesSettings>;
  upsertIfSesStateMatches?(
    tenantId: string,
    settings: TenantSesSettings,
    expected: TenantSesVerificationExpectation,
  ): Promise<TenantSesSettings | null>;
  updateQuotaIfSesStateMatches(tenantId: string, quota: TenantSesQuota, expected: TenantSesQuotaExpectation): Promise<boolean>;
}

export interface SnsWebhookDeliveryRepository {
  findByTenant(tenantId: string): Promise<SnsWebhookDelivery | null>;
  record(tenantId: string, delivery: SnsWebhookDelivery): Promise<void>;
}

export interface SesMarketingCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export interface TransactionalSesReadiness {
  ensure(
    tenantId: string,
    credentials: SesMarketingCredentials,
    settings: { configurationSet: string | null; snsTopicArn: string | null },
  ): Promise<Result<string, AppError>>;
}

export interface SesMarketingSender {
  send(input: {
    replyTo?: string;
    campaignSendId?: string;
    timeoutMs?: number;
    credentials: SesMarketingCredentials;
    from: { address: string; name: string };
    to: string;
    subject: string;
    html: string;
    text: string;
    headers: Record<string, string>;
    configurationSet: string | null;
  }): Promise<Result<{ messageId: string }, SesSendFailure>>;
}

export interface SesMarketingQuotaReader {
  read(credentials: SesMarketingCredentials): Promise<Result<{
    ratePerSecond: number;
    daily: number;
    sentLast24Hours: number;
    inSandbox: boolean;
  }, AppError>>;
}

export interface SesDkimRecord {
  name: string;
  type: 'CNAME';
  value: string;
}

export interface SesAccountIdentity {
  identity: string;
  kind: 'domain' | 'email';
  verified: boolean;
  dkimVerified: boolean;
}

export interface SesAccountIdentities {
  identities: SesAccountIdentity[];
  accessDeniedAction: string | null;
}

export interface SesOnboardingControlPlane {
  listIdentities(
    credentials: SesMarketingCredentials,
  ): Promise<Result<SesAccountIdentities, AppError>>;
  startDomainIdentity(
    credentials: SesMarketingCredentials,
    identity: string,
  ): Promise<Result<{ records: SesDkimRecord[] }, AppError>>;
  startEmailIdentity(
    credentials: SesMarketingCredentials,
    identity: string,
  ): Promise<Result<{ records: SesDkimRecord[] }, AppError>>;
  readIdentity(
    credentials: SesMarketingCredentials,
    identity: string,
  ): Promise<Result<{ verified: boolean; dkimVerified: boolean; records: SesDkimRecord[] }, AppError>>;
  ensureConfigurationSet(
    credentials: SesMarketingCredentials,
    name: string,
  ): Promise<Result<{ name: string }, AppError>>;
  ensureTopic(
    credentials: SesMarketingCredentials,
    name: string,
  ): Promise<Result<{ arn: string }, AppError>>;
  ensureSubscription(
    credentials: SesMarketingCredentials,
    input: { topicArn: string; endpoint: string },
  ): Promise<Result<{ confirmed: boolean; arn: string | null; endpoint: string }, AppError>>;
  listSubscriptions(
    credentials: SesMarketingCredentials,
    topicArn: string,
  ): Promise<Result<Array<{ arn: string | null; endpoint: string }>, AppError>>;
  unsubscribe(
    credentials: SesMarketingCredentials,
    subscriptionArn: string,
  ): Promise<Result<void, AppError>>;
  readInfrastructure(
    credentials: SesMarketingCredentials,
    input: {
      configurationSet: string;
      transactionalConfigurationSet: string;
      topicArn: string;
      endpoint: string;
      subscribedEndpoint: string | null;
    },
  ): Promise<Result<{ configurationSetReady: boolean; eventDestinationReady: boolean; subscriptionConfirmed: boolean }, AppError>>;
  ensureEventDestination(
    credentials: SesMarketingCredentials,
    input: {
      configurationSet: string;
      topicArn: string;
      engagementTracking: boolean;
    },
  ): Promise<Result<{ ready: true }, AppError>>;
  disableFeedbackForwarding(
    credentials: SesMarketingCredentials,
    identity: string,
  ): Promise<Result<{ disabled: true }, AppError>>;
  readQuota(
    credentials: SesMarketingCredentials,
  ): Promise<Result<{
    ratePerSecond: number;
    daily: number;
    sentLast24Hours: number;
    inSandbox: boolean;
  }, AppError>>;
  sendSimulator(
    credentials: SesMarketingCredentials,
    input: {
      from: { address: string; name: string };
      to: string;
      configurationSet: string;
    },
  ): Promise<Result<{ messageId: string }, AppError>>;
}

export interface MarketingThrottleRepository {
  claim(tenantId: string, input: {
    requested: number;
    now: string;
    ratePerSecond: number;
    dailyQuota: number;
    sentLast24Hours: number;
    quotaSnapshotAt: string;
  }): Promise<boolean>;
}

export interface VerifiedSnsEnvelope {
  messageId: string;
  timestamp: string;
  type: 'SubscriptionConfirmation' | 'Notification';
  topicArn: string;
  message: string;
  subscribeUrl: string | null;
}

export interface SnsVerifier {
  verify(input: {
    rawBody: string;
    headers: Record<string, string>;
    region: string;
  }): Promise<Result<VerifiedSnsEnvelope, AppError>>;
  confirmSubscription(input: { subscribeUrl: string; region: string }): Promise<Result<void, AppError>>;
}

export interface SchedulerPort {
  enqueueCampaignTick(tenantId: string, campaignId: string): Promise<Result<void, AppError>>;
  scheduleCampaignTick(tenantId: string, campaignId: string, runAt: string): Promise<Result<void, AppError>>;
  enqueueRetentionJobs(tenantId: string): Promise<Result<void, AppError>>;
}

export interface SchedulerRunRepository {
  start(run: SchedulerRun): Promise<void>;
  finalize(runId: string, input: {
    finishedAt: string;
    durationMs: number;
    status: 'completed' | 'failed';
    idle: boolean;
    error: string | null;
    totals: SchedulerRunTotals;
    tenants: SchedulerRunTenant[];
  }): Promise<SchedulerRun | null>;
  listPage(input: SchedulerRunListQuery): Promise<{
    runs: SchedulerRun[];
    nextCursor: string | null;
  }>;
  getWithTenants(runId: string): Promise<{ run: SchedulerRun; tenants: SchedulerRunTenant[] } | null>;
  getForTenant(tenantId: string, runId: string): Promise<SchedulerRunTenantItem | null>;
  listForTenant(tenantId: string, input: SchedulerRunListQuery): Promise<{
    items: SchedulerRunTenantItem[];
    nextCursor: string | null;
  }>;
  summarizeForTenant(tenantId: string, since: string): Promise<SchedulerRunTenantSummary>;
  failStale(input: { startedBefore: string; finishedAt: string; error: string }): Promise<number>;
  purge(
    input: { runsBefore: string; idleRunsBefore: string },
    options: { batchSize: number; timeoutMs: number },
  ): Promise<{ purged: number; cancelled: boolean }>;
}

export interface EmailHmac {
  compute(tenantId: string, normalizedEmail: string): string;
}

export interface MarketingSesCredentialResolver {
  resolve(tenantId: string, bundle?: EmailTransportBundle): Promise<Result<SesMarketingCredentials, AppError>>;
}

export interface TokenGenerator {
  nextToken(): string;
}

export interface AutomationIdempotencyRepository {
  claim(tenantId: string, record: AutomationIdempotencyKey): Promise<AutomationIdempotencyKey | null>;
  complete(tenantId: string, key: string, resourceId: string): Promise<void>;
  release(tenantId: string, key: string): Promise<void>;
  sweepExpired(now: string): Promise<number>;
}

export interface TenantAccessReader {
  listTenantsForStaff(userId: string): Promise<Membership[]>;
  listStaffForTenant(
    tenantId: string,
  ): Promise<Array<{ userId: string; email: string; staffRole: StaffRole; language: Language | null }>>;
  findStaffGrant(userId: string, lookup: TenantLookup): Promise<Membership | null>;
  findMember(tenantId: string, userId: string): Promise<Member | null>;
}

export interface AccountIdentity {
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export interface AccountIdentityReader {
  findById(userId: string): Promise<AccountIdentity | null>;
}

export interface AccountSecurityReader {
  read(userId: string): Promise<{
    hasPassword: boolean;
    twoFactorEnabled: boolean;
  }>;
}

/** Established authenticated session, before tenant resolution. */
export interface AuthenticatedUser {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  image: string | null;
}

/** One live provider session of a single account, without its bearer token. */
export interface AccountSession {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  userAgent: string | null;
}

export interface AuthPort {
  initialize(): Promise<void>;
  findUserByEmail(email: string): Promise<{ userId: string; emailVerified: boolean } | null>;
  /** Returns the authenticated user for a request, or null when anonymous. */
  getAuthenticatedUser(requestHeaders: Headers): Promise<AuthenticatedUser | null>;
  /** Unexpired sessions of one account, in provider order. */
  listSessions(userId: string): Promise<AccountSession[]>;
  /** Deletes the named sessions; ids that do not belong to the account are ignored. */
  revokeSessions(userId: string, sessionIds: readonly string[]): Promise<void>;
  /** Find-or-create a passwordless provider user for this email. Idempotent. */
  ensureUser(email: string): Promise<{ userId: string; created: boolean }>;
  /** Trigger a magic-link email through the configured EmailPort. */
  requestMagicLink(input: {
    email: string;
    callbackURL: string;
    tenantId?: string;
    tenantName?: string;
    language?: string;
    /** Host-derived base URL so the verify link lands on the requesting tenant domain. */
    baseUrl?: string;
    branding?: EmailBranding;
  }): Promise<void>;
  /**
   * Generate a magic-link URL for enrollment WITHOUT sending the default
   * magic-link email — the enroll use-case sends its own welcome email instead.
   * The dev link store is still populated when magic-link exposure is enabled.
   */
  createEnrollmentMagicLink(input: {
    email: string;
    callbackURL: string;
    baseUrl: string;
    tenantName: string;
    language: string;
  }): Promise<{ url: string }>;
}

export type MigrationCounts =
  | { expected: number; applied: number; current: boolean }
  | { expected: number; applied: null; journal: 'missing' | 'unreadable' };

type SchemaStatus = {
  expectedMigrations: number;
  schemaFingerprint: string | null;
  schemaFingerprintMatch: boolean | null;
} & (
  | { appliedMigrations: number; schemaCurrent: boolean }
  | { appliedMigrations: null; schemaCurrent: false; migrationJournal: 'missing' | 'unreadable' }
);

export interface HealthPort {
  pingDatabase(): Promise<boolean>;
  migrationCounts(): Promise<MigrationCounts>;
  schemaStatus(): Promise<SchemaStatus>;
}

/**
 * Every method takes the audit entries its own write implies and commits both
 * together: a start with no `impersonation_started`, or an ended row with no
 * `impersonation_ended`, is a hole the sweep cannot fill afterwards.
 */
export interface ImpersonationSessionRepository {
  /**
   * Opening supersedes and inserts in one step: the one-view-per-login invariant
   * cannot survive two callers interleaving the end and the insert.
   */
  open(
    tenantId: string,
    session: ImpersonationSession,
    tokenHash: string,
    audit: (superseded: ImpersonationSession[]) => TenantAuditEventInput[],
  ): Promise<void>;
  findById(tenantId: string, id: string): Promise<(ImpersonationSession & { tokenHash: string }) | null>;
  end(
    tenantId: string,
    id: string,
    endedAt: string,
    audit: (ended: ImpersonationSession) => TenantAuditEventInput,
  ): Promise<ImpersonationSession | null>;
  endLapsed(
    tenantId: string,
    now: string,
    audit: (
      lapsed: Array<{ session: ImpersonationSession; actorEmail: string }>,
    ) => TenantAuditEventInput[],
  ): Promise<number>;
  listLapsedTenantIds(now: string): Promise<string[]>;
}

/** Append-only tenant audit trail; entries are never updated or deleted. */
export interface TenantAuditEventRepository {
  list(tenantId: string, query: TenantAuditEventListQuery): Promise<TenantAuditEventPage>;
  record(tenantId: string, event: TenantAuditEventInput): Promise<void>;
}

interface OrganizationCreationInput {
  organization: Organization;
  owner: Omit<OrganizationMember, 'organizationId'>;
  audit: ReadonlyArray<Omit<OrganizationAuditEvent, 'organizationId'>>;
}

type OrganizationSuspended = { status: 'organization_suspended' };

type OrganizationCreationResult =
  | { status: 'created'; organization: Organization }
  | { status: 'existing'; organization: Organization }
  | { status: 'conflict' }
  | { status: 'owner_unverified' };

export interface OrganizationRepository {
  /**
   * One transaction: the organization, its owner membership and the audit rows.
   * A slug that already exists returns it when the owner is one of its owners.
   */
  createWithOwner(input: OrganizationCreationInput): Promise<OrganizationCreationResult>;
  findById(organizationId: string): Promise<Organization | null>;
  setMaxWorkspaces(
    organizationId: string,
    input: { maxWorkspaces: number; updatedAt: string; audit: Omit<OrganizationAuditEvent, 'organizationId'> },
  ): Promise<Organization | null>;
  findSettings(organizationId: string): Promise<OrganizationSettings | null>;
  /**
   * One transaction: fields equal to the stored values are dropped, and only a real change
   * updates the row and writes its audit row, which names the changed fields.
   * A suspended organization, read from the locked row, is refused without a write.
   */
  updateSettings(
    organizationId: string,
    input: { update: OrganizationUpdate; updatedAt: string; audit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'> },
  ): Promise<{ status: 'updated'; organization: Organization; settings: OrganizationSettings; changed: boolean } | { status: 'config_inherited' } | OrganizationSuspended | null>;
}

type OrganizationSecretAuditInput = Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;

export interface OrganizationSecretRepository {
  listByOrganization(organizationId: string): Promise<OrganizationSecret[]>;
  set(
    organizationId: string,
    input: { secret: Omit<OrganizationSecret, 'organizationId'>; group: ConfigGroup; audit: OrganizationSecretAuditInput },
  ): Promise<{ status: 'set'; secret: OrganizationSecret } | OrganizationSuspended>;
  /**
   * Refuses while a workspace of the organization takes the key's group from the organization;
   * otherwise deletes the secret and writes its secret.deleted audit row in the same transaction.
   */
  delete(
    organizationId: string,
    input: { key: OrganizationSecretKey; group: ConfigGroup; audit: OrganizationSecretAuditInput },
  ): Promise<{ status: 'deleted'; secret: OrganizationSecret } | { status: 'not_found' } | { status: 'config_inherited' } | { status: 'stripe_endpoint_configured' } | OrganizationSuspended>;
}

export interface OrganizationStripeModeState {
  key: OrganizationSecret | null;
  endpoint: OrganizationStripeEndpoint | null;
  inherited: boolean;
}

export type OrganizationStripeWriteRefusal =
  | OrganizationSuspended
  | { status: 'organization_owner_required' }
  | { status: 'configuration_changed' }
  | { status: 'provider_account_mismatch' }
  | { status: 'config_inherited' };

export type OrganizationStripeSlot = { status: 'loaded'; state: OrganizationStripeModeState } | { status: 'unreadable' };

// A provider deletion cannot be rolled back, so it is decided on the connection holding the slot lock, after the previous holder settled.
export interface OrganizationStripeRepository {
  readMode(organizationId: string, mode: StripeMode): Promise<OrganizationStripeModeState>;
  loadSlot(organizationId: string, mode: StripeMode): Promise<OrganizationStripeSlot>;
  configure(organizationId: string, input: {
    mode: StripeMode;
    actorUserId: string;
    expectedEndpoint: OrganizationStripeEndpoint | null;
    sameAccountProven: boolean;
    key: Omit<OrganizationSecret, 'organizationId'>;
    audit: Omit<OrganizationAuditEvent, 'organizationId'>;
    register: () => Promise<Result<OrganizationStripeEndpoint, AppError>>;
  }): Promise<{ status: 'configured'; state: OrganizationStripeModeState } | OrganizationStripeWriteRefusal | { status: 'provider_failed'; error: AppError }>;
  reconcileConfiguration(organizationId: string, input: {
    mode: StripeMode;
    auditId: string;
    replacedEndpointId: string | null;
    removeEndpoint: () => Promise<boolean>;
  }): Promise<{ status: 'committed'; state: OrganizationStripeModeState } | { status: 'rolled_back'; endpointRemoved: boolean } | { status: 'busy' }>;
  sweep(organizationId: string, input: {
    mode: StripeMode;
    removeOrphans: (committed: OrganizationStripeModeState) => Promise<boolean>;
  }): Promise<{ status: 'swept'; complete: boolean } | { status: 'busy' }>;
  remove(organizationId: string, input: {
    mode: StripeMode;
    actorUserId: string;
    audit: Omit<OrganizationAuditEvent, 'organizationId'>;
    removeEndpoint: (state: OrganizationStripeModeState) => Promise<Result<void, AppError>>;
  }): Promise<{ status: 'removed' } | OrganizationStripeWriteRefusal | { status: 'provider_failed'; error: AppError }>;
}

export interface TenantConfigSourceRepository {
  listByTenant(tenantId: string): Promise<TenantConfigSource[]>;
}

type InheritedConfig<Value> = { source: 'workspace' } | { source: 'organization'; value: Value | null };

export type InheritedStorage =
  | { source: 'workspace' }
  | { source: 'organization'; subfolder: string | null; switchedAt: string; secret: OrganizationSecret | null };

export type StorageInEffect = InheritedStorage | { source: 'switching' };

export interface EmailTransportSnapshot {
  source: EmailTransportSource;
  settings: TenantSesSettings | null;
  secrets: Partial<Record<EmailTransportKey, StoredSecretEnvelope>>;
  claimedSenderIdentities: string[];
  verifiedWorkspaceDomains: string[];
  sesStateFingerprint?: string;
}

export interface EffectiveEmailTransport {
  read(tenantId: string): Promise<EmailTransportBundle>;
  status(tenantId: string): Promise<EmailTransportStatus>;
}

export type InvoicingWorkspaceSettings = Pick<
  TenantSettings,
  | 'autoIssueInvoices'
  | 'autoIssueInvoiceScope'
  | 'invoiceVatMode'
  | 'invoiceVatRatePercent'
  | 'invoiceExemptionBasisKind'
  | 'invoiceExemptionBasis'
  | 'invoicingProvider'
  | 'ksefSubmissionMode'
  | 'invoiceSellerName'
  | 'invoiceSellerAddress'
>;

export type InvoicingOrganizationSettings = Pick<
  OrganizationSettings,
  'legalName' | 'legalAddress' | 'invoicingProvider' | 'ksefSubmissionMode'
>;

export interface InvoicingConfigSnapshot {
  source: InvoicingSource;
  organizationStatus: Organization['status'] | null;
  workspaceSettings: InvoicingWorkspaceSettings | null;
  organizationSettings: InvoicingOrganizationSettings | null;
  secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>>;
}

export interface StoredShipxSecret extends StoredSecretEnvelope {
  maskedPreview: string;
  updatedAt: string;
}

export interface ShipxConfigSnapshot {
  source: ShippingSourceChoice;
  organizationStatus: 'active' | 'suspended' | null;
  legacyEnvironment: ShipxEnvironment | null;
  sender: ShipxSender | null;
  lockerSendingMethod: ShipxLockerSendingMethod;
  courierSendingMethod: ShipxCourierSendingMethod;
  secrets: Partial<Record<TenantSecretKey, StoredShipxSecret>>;
}

export interface EffectiveTenantConfigReader {
  readEmailTransport(tenantId: string): Promise<EmailTransportSnapshot>;
  readInvoicing(tenantId: string): Promise<InvoicingConfigSnapshot>;
  readShipx(tenantId: string): Promise<ShipxConfigSnapshot>;
  findInheritedSecret(tenantId: string, key: OrganizationSecretKey): Promise<InheritedConfig<OrganizationSecret>>;
  findInheritedSettings(tenantId: string, group: ConfigGroup): Promise<InheritedConfig<OrganizationSettings>>;
  findInheritedStorage(tenantId: string): Promise<InheritedStorage>;
  /**
   * Answers `switching` while the workspace's storage source is being changed, so nothing is read from or
   * written to a storage that the change is about to replace.
   */
  findStorageInEffect(tenantId: string): Promise<StorageInEffect>;
}

export interface OrganizationPaymentConfig {
  source: 'organization';
  keyPresent: boolean;
  webhookReady: boolean;
  keyMode: StripeMode | null;
}

export type PaymentSource = { source: 'workspace' } | OrganizationPaymentConfig;

export interface PaymentSourceReader {
  read(tenantId: string, mode: StripeMode): Promise<PaymentSource>;
}

export interface StoredSecretEnvelope {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export interface WorkspacePaymentEvidence {
  organizationKey: StoredSecretEnvelope | null;
  organizationEndpoint: (StoredSecretEnvelope & { endpointId: string }) | null;
  workspaceKey: StoredSecretEnvelope | null;
  workspaceWebhookSecret: StoredSecretEnvelope | null;
  workspaceEndpointId: StoredSecretEnvelope | null;
}

export interface WorkspacePaymentModeSnapshot {
  source: PaymentSourceChoice;
  organizationEndpointReadable: boolean;
  evidence: WorkspacePaymentEvidence;
}

export interface WorkspacePaymentSnapshot {
  workspaceSlug: string | null;
  organization: { id: string; slug: string; name: string } | null;
  modes: Readonly<Record<StripeMode, WorkspacePaymentModeSnapshot>>;
}

export type WorkspacePaymentSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | { status: 'provider_objects_present' }
  | { status: 'checkout_in_progress' }
  | { status: 'provider_account_mismatch' }
  | OrganizationSuspended;

export interface WorkspacePaymentSourceChange {
  organizationId: string | null;
  mode: StripeMode;
  source: PaymentSourceChoice;
  expectedSource: PaymentSourceChoice;
  actor: { side: 'organization' | 'workspace'; userId: string };
  expected: WorkspacePaymentEvidence;
  sameAccountProven: boolean;
  checkoutInFlightSince: string;
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data' | 'at'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason' | 'at'>;
}

export interface WorkspaceEmailSourceSnapshot {
  organization: { id: string; slug: string; name: string; suspended: boolean } | null;
  source: EmailTransportSource;
  settings: TenantSesSettings | null;
  organizationSecrets: Partial<Record<EmailTransportKey, StoredSecretEnvelope>>;
  claimedSenderIdentities: string[];
  verifiedWorkspaceDomains: string[];
}

export type WorkspaceEmailSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'email_delivery_in_progress' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | OrganizationSuspended;

export interface WorkspaceEmailSourceChange {
  organizationId: string | null;
  source: EmailTransportSource;
  expectedSource: EmailTransportSource;
  actor: { side: 'organization' | 'workspace'; userId: string };
  expectedOrganizationSecrets: Partial<Record<EmailTransportKey, StoredSecretEnvelope>>;
  expectedSender: { fromName: string; fromAddress: string; identity: string } | null;
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason'>;
}

export interface WorkspaceEmailSourceRepository {
  read(tenantId: string): Promise<WorkspaceEmailSourceSnapshot>;
  readInOrganization(tenantId: string, organizationId: string): Promise<WorkspaceEmailSourceSnapshot | null>;
  change(tenantId: string, input: WorkspaceEmailSourceChange): Promise<{ status: 'changed' } | { status: 'unchanged' } | WorkspaceEmailSourceRefusal>;
}

export interface WorkspacePaymentSourceRepository {
  freshSwitchRefusal(tenantId: string, mode: StripeMode, since: string): Promise<'provider_objects_present' | 'checkout_in_progress' | null>;
  read(tenantId: string): Promise<WorkspacePaymentSnapshot>;
  readInOrganization(tenantId: string, organizationId: string): Promise<WorkspacePaymentSnapshot | null>;
  change(tenantId: string, input: WorkspacePaymentSourceChange): Promise<{ status: 'changed' } | { status: 'unchanged' } | WorkspacePaymentSourceRefusal>;
}

export interface WorkspaceInvoicingEvidence {
  organizationSettings: Pick<OrganizationSettings, 'legalName' | 'legalAddress' | 'invoicingProvider' | 'ksefSubmissionMode'> | null;
  organizationSecrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>>;
}

export interface WorkspaceInvoicingSnapshot {
  workspaceSlug: string | null;
  organization: { id: string; slug: string; name: string; status: Organization['status'] } | null;
  source: InvoicingSource;
  series: string | null;
  workspace: { invoicingProvider: OrganizationSettings['invoicingProvider']; secretKeys: InvoicingSecretKey[] };
  evidence: WorkspaceInvoicingEvidence;
}

export type WorkspaceInvoicingSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | { status: 'ksef_submission_in_progress' }
  | { status: 'ifirma_invoices_present' }
  | { status: 'invoice_series_taken' }
  | { status: 'invoice_series_fixed' }
  | OrganizationSuspended;

export interface WorkspaceInvoicingSourceChange {
  organizationId: string | null;
  source: InvoicingSource;
  expectedSource: InvoicingSource;
  requestedSeries: string | null;
  defaultSeries: string;
  at: string;
  actor: { side: 'organization' | 'workspace'; userId: string };
  expected: WorkspaceInvoicingEvidence;
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data' | 'at'>;
  cutoverAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data' | 'at'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason' | 'at'>;
}

export interface WorkspaceInvoicingSourceRepository {
  read(tenantId: string): Promise<WorkspaceInvoicingSnapshot>;
  readInOrganization(tenantId: string, organizationId: string): Promise<WorkspaceInvoicingSnapshot | null>;
  change(tenantId: string, input: WorkspaceInvoicingSourceChange): Promise<
    | { status: 'changed'; source: InvoicingSource; series: string | null }
    | { status: 'unchanged'; source: InvoicingSource; series: string | null }
    | WorkspaceInvoicingSourceRefusal
  >;
}

export type WorkspaceShippingSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | { status: 'organization_shipping_unconfigured' }
  | OrganizationSuspended;

export interface WorkspaceShippingSourceChange {
  organizationId: string | null;
  source: ShippingSourceChoice;
  actor: { side: 'organization' | 'workspace'; userId: string };
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason'>;
}

export interface WorkspaceShippingSourceRepository {
  change(tenantId: string, input: WorkspaceShippingSourceChange): Promise<{ status: 'changed' } | { status: 'unchanged' } | WorkspaceShippingSourceRefusal>;
}

export type WorkspaceFurgonetkaSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | { status: 'organization_furgonetka_unconfigured' }
  | OrganizationSuspended;

export interface WorkspaceFurgonetkaSourceChange {
  organizationId: string | null;
  source: FurgonetkaSourceChoice;
  actor: { side: 'organization' | 'workspace'; userId: string };
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason'>;
}

export interface WorkspaceFurgonetkaSourceRepository {
  change(tenantId: string, input: WorkspaceFurgonetkaSourceChange): Promise<{ status: 'changed' } | { status: 'unchanged' } | WorkspaceFurgonetkaSourceRefusal>;
}

export type WorkspaceStorageSourceRefusal =
  | { status: 'configuration_changed' }
  | { status: 'not_in_organization' }
  | { status: 'organization_owner_required' }
  | { status: 'workspace_owner_required' }
  | { status: 'organization_storage_unconfigured' }
  | { status: 'stored_objects_present' }
  | { status: 'stored_objects_unverified' }
  | { status: 'storage_busy' }
  | OrganizationSuspended;

export type StoredObjectsCheck = (
  secretResolver: TenantSecretResolver,
) => Promise<'stored_objects_present' | 'stored_objects_unverified' | null>;

export interface WorkspaceStorageSourceChange {
  organizationId: string | null;
  expected: WorkspaceStorageSource;
  target: WorkspaceStorageSource;
  /**
   * Runs inside the change, after storage resolution for the workspace has been held back for everyone else,
   * with a resolver that still answers, so no upload can be completed against the storage being left between
   * the check and the change.
   */
  storedObjectsCheck: StoredObjectsCheck | null;
  actor: { side: 'organization' | 'workspace'; userId: string };
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason'>;
}

export interface WorkspaceStorageSourceSnapshot extends WorkspaceStorageSource {
  organization: Pick<Organization, 'id' | 'slug' | 'name'> | null;
}

export interface WorkspaceStorageSourceRepository {
  read(tenantId: string): Promise<WorkspaceStorageSourceSnapshot>;
  change(tenantId: string, input: WorkspaceStorageSourceChange): Promise<{ status: 'changed' } | { status: 'unchanged' } | WorkspaceStorageSourceRefusal>;
}

export interface OrganizationStorageState {
  secret: OrganizationSecret | null;
  inheritingWorkspaces: number;
}

export interface OrganizationStorageRepository {
  read(organizationId: string): Promise<OrganizationStorageState>;
  configure(
    organizationId: string,
    input: {
      secret: Omit<OrganizationSecret, 'organizationId'>;
      location: OrganizationStorageLocation;
      objectsCopied: boolean;
      audit: Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;
    },
  ): Promise<{ status: 'configured'; inheritingWorkspaces: number } | { status: 'inheriting_workspaces_present' } | OrganizationSuspended>;
}

type OrganizationMemberAuditInput = Omit<OrganizationAuditEvent, 'organizationId' | 'data'>;

type OrganizationMemberChangeResult<Done extends string> =
  | { status: Done; member: OrganizationMemberAccount }
  | { status: 'not_member' }
  | { status: 'last_owner' }
  | { status: 'organization_owner_required' }
  | OrganizationSuspended;

export interface OrganizationMemberRepository {
  find(organizationId: string, userId: string): Promise<OrganizationMember | null>;
  listAccounts(organizationId: string): Promise<OrganizationMemberAccount[]>;
  listForUser(userId: string): Promise<OrganizationMember[]>;
  /**
   * Member writes serialize on the organization row and re-check, in the same transaction as the change
   * and its audit row, that the organization is not suspended, that the actor is still an owner and that at least one owner remains.
   */
  addAccount(
    organizationId: string,
    input: { actorUserId: string; member: Omit<OrganizationMember, 'organizationId'>; audit: OrganizationMemberAuditInput },
  ): Promise<
    | { status: 'added' | 'already_member'; member: OrganizationMemberAccount }
    | { status: 'account_unverified' }
    | { status: 'organization_owner_required' }
    | OrganizationSuspended
  >;
  changeRole(
    organizationId: string,
    input: { actorUserId: string; userId: string; role: OrganizationRole; audit: OrganizationMemberAuditInput },
  ): Promise<OrganizationMemberChangeResult<'changed' | 'unchanged'>>;
  remove(
    organizationId: string,
    input: { actorUserId: string; userId: string; audit: OrganizationMemberAuditInput },
  ): Promise<OrganizationMemberChangeResult<'removed'>>;
}

/** Append-only organization audit trail; entries are never updated or deleted. */
export interface OrganizationAuditRepository {
  list(organizationId: string, query: { limit: number }): Promise<OrganizationAuditEvent[]>;
}

interface OrganizationWorkspaceChange {
  organizationId: string;
  actorUserId: string;
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId'>;
}

type OrganizationWorkspaceLinkResult =
  | { status: 'linked' | 'already_linked'; workspace: OrganizationWorkspace }
  | { status: 'workspace_quota_exceeded' }
  | { status: 'workspace_owner_required' }
  | { status: 'organization_owner_required' }
  | { status: 'linked_elsewhere' }
  | OrganizationSuspended;

type OrganizationWorkspaceUnlinkResult =
  | { status: 'unlinked' | 'not_linked'; workspace: OrganizationWorkspace }
  | { status: 'config_sources_present' }
  | { status: 'organization_owner_required' }
  | { status: 'linked_elsewhere' }
  | { status: 'not_in_organization' }
  | OrganizationSuspended;

interface WorkspaceOwnerUnlink {
  actorUserId: string;
  organizationAudit: Omit<OrganizationAuditEvent, 'organizationId'>;
  tenantAudit: Omit<TenantAuditEventInput, 'tenantId' | 'reason'>;
}

type WorkspaceOwnerUnlinkResult =
  | { status: 'unlinked'; workspace: OrganizationWorkspace; organizationId: string }
  | { status: 'not_linked'; workspace: OrganizationWorkspace }
  | { status: 'workspace_owner_required' }
  | { status: 'linked_elsewhere' }
  | { status: 'config_sources_present' };

/**
 * Every change re-checks its authority inside one transaction with the change and both audit rows.
 * Linking needs a direct workspace owner who owns the organization. Unlinking needs either side:
 * `unlink` an organization owner, `unlinkAsWorkspaceOwner` a direct owner grant in the workspace.
 * `link` and `unlink` refuse a suspended organization; `unlinkAsWorkspaceOwner` stays open to the workspace side
 * and answers `linked_elsewhere` when the workspace moved to another organization while the call waited for its locks.
 */
export interface OrganizationWorkspaceRepository {
  link(tenantId: string, input: OrganizationWorkspaceChange): Promise<OrganizationWorkspaceLinkResult>;
  unlink(tenantId: string, input: OrganizationWorkspaceChange): Promise<OrganizationWorkspaceUnlinkResult>;
  unlinkAsWorkspaceOwner(tenantId: string, input: WorkspaceOwnerUnlink): Promise<WorkspaceOwnerUnlinkResult>;
  list(organizationId: string): Promise<OrganizationWorkspace[]>;
}

export interface ImpersonationTokenCodec {
  issue(sessionId: string): { token: string; tokenHash: string };
  verify(token: string): { sessionId: string; tokenHash: string } | null;
}

export interface PlatformDataResetPort {
  run(): Promise<{ wiped: WipedTable[] }>;
}

export interface SmokeTenantReseedPort {
  run(): Promise<{ tenantId: string; wiped: WipedTable[] }>;
}

export interface PlatformAuditRepository {
  record(event: PlatformAuditEvent): Promise<void>;
}

export interface IdGenerator {
  nextId(): string;
}

export interface VatRegister {
  lookup(nip: string, date: string): Promise<Result<{
    name: string;
    residenceAddress?: string | null | undefined;
    workingAddress?: string | null | undefined;
  } | null, AppError>>;
}

export interface Clock {
  nowIso(): string;
}

export interface ActivityReportRepository {
  activitySummary(tenantId: string, query: ActivitySummaryQuery): Promise<ActivitySummary>;
  memberActivity(tenantId: string, query: MemberActivityQuery): Promise<MemberActivity>;
}

export interface ProviderCustomerOwnerRepository {
  claimStripeCustomer(
    tenantId: string, claim: { customerId: string; memberId: string; claimedAt: string },
  ): Promise<'this-workspace' | 'another-workspace'>;
}

interface SubscriptionAdoptionMemberLock {
  findByIdForShare(tenantId: string, memberId: string): Promise<Member | null>;
}

export interface SubscriptionAdoptionRepositories {
  members: Pick<MemberRepository, 'findByEmail'> & SubscriptionAdoptionMemberLock;
  customerOwners: ProviderCustomerOwnerRepository;
  products: Pick<ProductRepository, 'findById'>;
  prices: Pick<ProductPriceRepository, 'listByProduct' | 'findById' | 'create'>;
  subscriptions: Pick<MemberSubscriptionRepository, 'findByProviderSubscriptionId' | 'create' | 'update'>;
  grants: Pick<ProductGrantRepository, 'findGrant' | 'createGrant' | 'setGrantWindow'>;
  memberEvents: Pick<MemberEventRepository, 'append'>;
  stripeWebhookOwnership: StripeWebhookOwnershipReader;
  configSources: Pick<EffectiveTenantConfigReader, 'findInheritedSecret'>;
}

export interface SubscriptionAdoptionTransaction {
  run<T>(
    tenantId: string,
    stripe: { subscriptionId: string; customerId: string },
    operation: (repositories: SubscriptionAdoptionRepositories) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>>;
}

export interface LessonEditionVersion extends LessonEdition {
  version: EntityVersionRecord;
}

export interface LessonEditionRepository {
  list(tenantId: string, lessonId: string): Promise<LessonEditionVersion[]>;
  find(tenantId: string, lessonId: string, number: string): Promise<EntityVersionRecord | null>;
  mark(tenantId: string, version: EntityVersionRecord, edition: LessonEditionInput, markedAt: string, expectedEditionNumber: string | null): Promise<LessonEdition | 'conflict'>;
  unmark(tenantId: string, lessonId: string, number: string): Promise<boolean>;
}

export interface LessonEditionRepositories {
  lessonEditions: LessonEditionRepository;
  entityVersions: EntityVersionRepository;
  lessons: Pick<CourseLessonRepository, 'findById'>;
}

export interface LessonEditionTransaction {
  run<T>(tenantId: string, lessonId: string, operation: (repositories: LessonEditionRepositories) => Promise<Result<T, AppError>>): Promise<Result<T, AppError>>;
}

export interface TenantTeamRepository {
  list(tenantId: string): Promise<TenantTeamMember[]>;
  findOrganizationStaff(tenantId: string): Promise<TenantTeamOrganization | null>;
  inviteAdmin(tenantId: string, userId: string, email: string, id: string, audit: TenantAuditEventInput): Promise<boolean>;
  activateInvitation(tenantId: string, userId: string, id: string, audit: TenantAuditEventInput): Promise<boolean>;
  revokeInvitation(tenantId: string, userId: string, audit: TenantAuditEventInput): Promise<boolean>;
  removeAdmin(tenantId: string, userId: string, audit: TenantAuditEventInput): Promise<boolean>;
}

export interface ChangeProposalEventDraft {
  id: string;
  actorUserId: string | null;
  apiKeyId: string | null;
  note: string | null;
  at: string;
}

export interface ChangeProposalListQuery {
  status?: ChangeProposalListStatus;
  cursor?: string;
  groupId?: string;
  limit: number;
  now: string;
}

export interface ChangeProposalPage {
  proposals: ChangeProposal[];
  nextCursor: string | null;
}

export type ChangeProposalCreation =
  | { kind: 'created'; proposal: ChangeProposal }
  | { kind: 'cap_exceeded'; cap: ChangeProposalCap }
  | { kind: 'key_inactive' }
  | { kind: 'image_missing' }
  | { kind: 'file_unavailable' }
  | { kind: 'coupon_in_group' }
  | { kind: 'busy' };

export interface ChangeProposalTransition {
  status: ChangeProposalTerminalStatus;
  decidedByUserId: string | null;
  decidedAt: string;
  decisionNote: string | null;
  appliedResourceId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  event: ChangeProposalEventDraft;
}

export interface ChangeProposalTransitionGuard {
  keyId?: string;
  unexpiredAt?: string;
}

/** A write whose lock wait or statement time ran out has rolled back completely and answers busy. */
export type ChangeProposalWrite<T> = { kind: 'written'; value: T } | { kind: 'busy' };

export type ChangeProposalDecision =
  | { kind: 'move'; at: string; transition: ChangeProposalTransition }
  | { kind: 'record_expiry'; at: string; event: ChangeProposalEventDraft }
  | { kind: 'refuse'; at: string };

type ChangeProposalDecisionOutcome =
  | { kind: 'decided'; decision: ChangeProposalDecision; proposal: ChangeProposal }
  | { kind: 'not_found' }
  | { kind: 'busy' };

/**
 * Proposals are tenant-scoped; key-side reads also take the proposing key, so a key reaches only its own rows.
 * Every status change and its event commit together, and events get the next per-proposal sequence.
 */
export interface ChangeProposalRepository {
  /**
   * `images` are the quarantined images of the proposing key the proposal attaches; one that is gone by the insert answers
   * `image_missing`. `files` are the staged files of the proposing key it attaches: holding their rows, each must still
   * be staged and attached by no other pending, unexpired proposal, or the answer is `file_unavailable`; the stored
   * proposal then holds each of them.
   */
  create(
    tenantId: string,
    proposal: ChangeProposal,
    event: ChangeProposalEventDraft,
    now: string,
    images?: readonly ProposalImageReference[],
    files?: readonly string[],
  ): Promise<ChangeProposalCreation>;
  countCapReached(tenantId: string, keyId: string, now: string, operation: string): Promise<ChangeProposalCountCap | null>;
  findById(tenantId: string, id: string): Promise<ChangeProposal | null>;
  list(tenantId: string, query: ChangeProposalListQuery): Promise<ChangeProposalPage>;
  findByKey(tenantId: string, keyId: string, id: string): Promise<ChangeProposal | null>;
  listByKey(tenantId: string, keyId: string, query: ChangeProposalListQuery): Promise<ChangeProposalPage>;
  lockPending(tenantId: string, id: string, guard?: ChangeProposalTransitionGuard): Promise<ChangeProposal | null>;
  transition(
    tenantId: string,
    id: string,
    transition: ChangeProposalTransition,
    guard?: ChangeProposalTransitionGuard,
  ): Promise<ChangeProposalWrite<ChangeProposal | null>>;
  /**
   * Locks the proposal row whatever its status, then asks `decide` what to do with exactly the locked row, so the
   * decision and the time it reads come after the lock wait: move a pending row, record its expiry, or change nothing.
   */
  decide(
    tenantId: string,
    id: string,
    guard: Pick<ChangeProposalTransitionGuard, 'keyId'>,
    decide: (locked: ChangeProposal) => ChangeProposalDecision,
  ): Promise<ChangeProposalDecisionOutcome>;
  recordExpiry(tenantId: string, id: string, event: ChangeProposalEventDraft): Promise<ChangeProposalWrite<boolean>>;
  /** Pending, unexpired proposals at `now`, and the distinct groups they belong to. */
  countPending(tenantId: string, now: string): Promise<{ proposals: number; groups: number }>;
  hasAny(tenantId: string): Promise<boolean>;
}

export interface ChangeProposalEventRepository {
  listByProposal(tenantId: string, proposalId: string): Promise<ChangeProposalEvent[]>;
}

export interface ChangeProposalGroupWithItems {
  group: ChangeProposalGroup;
  items: ChangeProposal[];
}

export type ChangeProposalGroupCreation =
  | { kind: 'created'; group: ChangeProposalGroup }
  | { kind: 'cap_exceeded' }
  | { kind: 'key_inactive' }
  | { kind: 'busy' };

export type ChangeProposalGroupItemAddition =
  | ChangeProposalCreation
  | { kind: 'not_found' }
  | { kind: 'group_closed'; current: ChangeProposalGroupWithItems; at: string }
  | { kind: 'group_full' }
  | { kind: 'group_changed' }
  | { kind: 'repeated_item'; existingId: string }
  | { kind: 'coupon_in_group' }
  | CourseGroupConflict;

export interface ChangeProposalGroupItemTransition {
  id: string;
  transition: ChangeProposalTransition;
}

export type ChangeProposalGroupDecision =
  | { kind: 'move'; at: string; transitions: readonly ChangeProposalGroupItemTransition[] }
  | { kind: 'record_expiry'; at: string; event: (proposalId: string) => ChangeProposalEventDraft }
  | { kind: 'refuse'; at: string };

type ChangeProposalGroupDecisionOutcome =
  | { kind: 'decided'; decision: ChangeProposalGroupDecision; group: ChangeProposalGroup; items: ChangeProposal[] }
  | { kind: 'not_found' }
  | { kind: 'busy' };

/**
 * Groups are tenant-scoped and belong to the key that created them; key-side reads take that key, so another key's
 * group reads as missing. Items keep their position order, and a group-wide transition changes every item of the
 * group or none of them, with each item's event in position order.
 */
export interface ChangeProposalGroupRepository {
  create(tenantId: string, group: ChangeProposalGroup, now: string): Promise<ChangeProposalGroupCreation>;
  findById(tenantId: string, id: string): Promise<ChangeProposalGroupWithItems | null>;
  findByKey(tenantId: string, keyId: string, id: string): Promise<ChangeProposalGroupWithItems | null>;
  listByIds(tenantId: string, ids: readonly string[]): Promise<ChangeProposalGroup[]>;
  /**
   * Stores `proposal` at its `groupPosition`, which must be the next free position of an open group of the same key;
   * whether the group is still open is judged at the clock's time once the group and its items are locked.
   */
  addItem(
    tenantId: string,
    proposal: ChangeProposal,
    event: ChangeProposalEventDraft,
    clock: Clock,
    images?: readonly ProposalImageReference[],
    files?: readonly string[],
  ): Promise<ChangeProposalGroupItemAddition>;
  /** Locks the group row, then its item rows in the order key revocation takes them, until the surrounding transaction ends. */
  lock(tenantId: string, id: string): Promise<ChangeProposalGroupWithItems | null>;
  /**
   * Locks the group and its items, then asks `decide` what to do with exactly the locked items, so the decision and the
   * time it reads come after every lock wait: move every item, record the expiry on every item, or change nothing.
   */
  decide(
    tenantId: string,
    id: string,
    guard: Pick<ChangeProposalTransitionGuard, 'keyId'>,
    decide: (locked: ChangeProposalGroupWithItems) => ChangeProposalGroupDecision,
  ): Promise<ChangeProposalGroupDecisionOutcome>;
  /**
   * Inside a change proposal transaction only: moves every item of the group at once; null, changing nothing, unless
   * `transitions` names exactly the group's items in position order and each is pending.
   */
  transition(
    tenantId: string,
    id: string,
    transitions: readonly ChangeProposalGroupItemTransition[],
    guard?: ChangeProposalTransitionGuard,
  ): Promise<ChangeProposal[] | null>;
  recordExpiry(tenantId: string, id: string, event: (proposalId: string) => ChangeProposalEventDraft): Promise<ChangeProposalWrite<boolean>>;
  /** Deletes a group of the key that never received an item; false when it has items or is not the key's. */
  deleteEmpty(tenantId: string, keyId: string, id: string): Promise<ChangeProposalWrite<boolean>>;
}

export interface ChangeProposalTargetLabelRequest {
  kind: 'product' | 'price' | 'sales-link' | 'course' | 'lesson' | 'module';
  id: string;
}

interface ChangeProposalTargetLabel extends ChangeProposalTargetLabelRequest {
  label: string;
  price: ChangeProposalTargetPrice | null;
  course: ChangeProposalTargetCourse | null;
}

export interface ChangeProposalTargetLabelReader {
  labels(tenantId: string, targets: readonly ChangeProposalTargetLabelRequest[]): Promise<ChangeProposalTargetLabel[]>;
  /** The live title of each course, module and lesson of the workspace among the ids; an id that names none has no entry. */
  accessTitles(tenantId: string, ids: AccessItemIds): Promise<ChangeProposalAccessTitles>;
}

interface ChangeProposalAccessTitles {
  courses: ReadonlyArray<{ id: string; title: string; archived: boolean }>;
  modules: ReadonlyArray<{ id: string; title: string }>;
  lessons: ReadonlyArray<{ id: string; title: string }>;
}

interface ChangeProposalPerson {
  userId: string;
  email: string;
  emailVerified: boolean;
  /** The effective grant in the workspace: a direct staff row or one derived from the owning organisation. */
  staffRole: StaffRole | null;
}

export interface ChangeProposalPeopleReader {
  /** Every account among `userIds` that holds a staff grant in the workspace, read in a fixed number of queries whatever their count. */
  read(tenantId: string, userIds: readonly string[]): Promise<ChangeProposalPerson[]>;
}

export type ChangeProposalOwnerNotice = 'raise' | 'signal';

export interface ChangeProposalOwnerNotifier {
  /** How long a submission waits for `raiseForOwners` in all, the wait for a connection included. */
  readonly deadlineMs: number;
  /**
   * In one short transaction of its own, bounded in lock wait and statement time: finds every effective owner of the
   * workspace (direct or organisation-derived) and answers, per owner, the notification under the source key of
   * `build(owner)`: inserted when the owner has none; with `raise`, a read one is made unread again under the new id,
   * kind, payload and time; any other is answered as it is. Busy, having written nothing, when a bound ran out.
   */
  raiseForOwners(
    tenantId: string,
    build: (recipientUserId: string) => Notification,
    notice: ChangeProposalOwnerNotice,
  ): Promise<ChangeProposalWrite<Notification[]>>;
}

export type ChangeProposalTargetLockPurpose = 'change' | 'delete' | 'files';

export interface ChangeProposalGroupProducts {
  salesLinks: boolean;
  changedProductIds: readonly string[];
  exclusiveProductIds: readonly string[];
  linkedProductIds: readonly string[];
  priceIds: readonly string[];
}

export interface ChangeProposalTargetLocks {
  /**
   * Locks the live row a proposal changes until the surrounding transaction ends; false when it does not exist or its kind is not one this release knows.
   * `delete` takes the row exclusively and locks what the deletion destroys with it, so nothing referencing it can be added or changed meanwhile.
   * `files` takes a product the way live file writes do (key-share compatibly, its stock row, then exclusively), so they serialise with it.
   */
  lock(tenantId: string, target: ChangeProposalStoredTarget, purpose?: ChangeProposalTargetLockPurpose): Promise<boolean>;
  /**
   * Locks the workspace's courses among `courseIds` the way the live write of a product's access items does, before any
   * product row; a `course` target takes its row the same way. Returns the ids of the rows it locked, in id order.
   */
  lockCourses(tenantId: string, courseIds: readonly string[]): Promise<readonly string[]>;
  /**
   * Shares the courses and then the modules, each in id order, and returns the ids of the rows it locked, so a caller
   * can refuse a decision that rests on a row it did not lock.
   */
  lockLessonPlacement(tenantId: string, placement: LessonPlacementIds): Promise<LessonPlacementIds>;
  lockGroupProducts(tenantId: string, products: ChangeProposalGroupProducts): Promise<void>;
}

export interface SalesLinkRepository {
  list(tenantId: string): Promise<SalesLink[]>;
  findById(tenantId: string, id: string): Promise<SalesLink | null>;
  findBySlug(tenantId: string, slug: string): Promise<SalesLink | null>;
  save(tenantId: string, link: SalesLink, expectedRevision: number | null): Promise<Result<SalesLink, AppError>>;
  delete(tenantId: string, id: string, occurredAt: string, expectedRevision?: number): Promise<Result<void, AppError>>;
}

export type QuarantinedImageInsertion =
  | { kind: 'stored'; asset: QuarantinedImageAsset }
  | { kind: 'existing'; asset: QuarantinedImageAsset }
  | { kind: 'cap_exceeded'; cap: ChangeProposalImageCap }
  | { kind: 'store_failed'; error: AppError }
  | { kind: 'busy' };

interface QuarantinedImageWrite {
  present(existing: QuarantinedImageAsset): Promise<Result<boolean, AppError>>;
  store(): Promise<Result<void, AppError>>;
}

export type QuarantinedImageRelease =
  | { kind: 'key'; apiKeyId: string; images?: readonly ProposalImageReference[] }
  | { kind: 'sweep'; createdBefore: string; limit: number };

export type QuarantinedImageReleaseEnd = 'removed' | 'revived' | 'gone' | 'failed' | 'busy';

/** `unresolved`: the delete ended without a definite answer, so the storage may still carry it out later. */
type QuarantinedImageObjectRemoval = 'deleted' | 'failed' | 'unresolved';

type QuarantinedImageUploadDue = QuarantinedImageUpload & { deletedOnce: boolean };

/** The image a completion of the upload stored, without its kind, which the candidate key names. */
export type QuarantinedImageUploadResult = Omit<ProposalImageReference, 'kind'>;

export type QuarantinedImageUploadRecord =
  | { kind: 'recorded' }
  | { kind: 'cap_exceeded'; cap: ChangeProposalImageCap };

export interface QuarantinedImageLiveUse {
  inLiveUse(tenantId: string, path: string): Promise<boolean>;
  inAppliedProposal(tenantId: string, path: string): Promise<boolean>;
}

/**
 * The private images a propose-mode key uploaded for proposals; the rows, not a storage listing, are the record of what is
 * quarantined. A sweep call given `boundMs` ends every statement and lock wait by then; one that runs out lists nothing
 * and writes nothing, and leaves the rows for the next run.
 */
export interface QuarantinedImageRepository extends QuarantinedImageLiveUse {
  /**
   * Under a lock of the key, commits the image as a pending row (or revives a released row as pending) after counting
   * the key's other images and bytes, pending and released ones included; then runs `store` to write the object and, under the
   * lock again, marks the row written, or on a refused write rolls the row back. A write without a definite answer, or
   * a process that dies before the second commit, leaves the row pending and counted: no lookup sees it, and the sweep
   * removes its object and the row once `unresolvedDeleteGraceMs` passed. A pending row answers `busy`. The same bytes
   * again answer the unreleased row already there once `present` confirmed its object or `store` wrote it again under
   * the lock; the row stays written meanwhile, so a repair write whose answer is lost can leave one quarantined object
   * that no row counts when the row is released before that write lands. A released row
   * whose object delete ended without a definite answer answers `busy` and is not revived, so a late delete cannot
   * remove a new object, until the sweep has deleted it again.
   */
  insert(tenantId: string, asset: QuarantinedImageAsset, object: QuarantinedImageWrite): Promise<QuarantinedImageInsertion>;
  find(tenantId: string, apiKeyId: string, image: ProposalImageReference): Promise<QuarantinedImageAsset | null>;
  /**
   * Under the workspace proposal lock, locks the selected rows and marks released those no pending, unexpired proposal
   * of their key attaches; answers them together with selected rows released earlier, whose objects the caller removes
   * with `finishRelease` after this commit. `sweep` selects, longest waiting first (by the last failed removal or else the
   * creation), rows released earlier and the unattached rows created before `createdBefore` or of a revoked or deleted key.
   * `lockWaitMs` shortens every lock wait below the repository's own bound, and also bounds each statement by what is
   * left of it, measured from the start of the call; once it is spent no statement starts and the answer is `busy`.
   */
  release(tenantId: string, selection: QuarantinedImageRelease, now: string, lockWaitMs?: number): Promise<ChangeProposalWrite<QuarantinedImageAsset[]>>;
  /**
   * When the row is still released, commits, under the lock of the key that `insert` takes, the mark of a delete that
   * may still land (`delete_unresolved_at` at `now`), so neither a completion nor another release finish takes the row
   * until the delete is settled; then runs `removeObject` outside any transaction and, under the lock again, deletes the
   * row once it answers `deleted`, or records the failed attempt at `now`, keeping the mark for an `unresolved` delete
   * and clearing it for a `failed` one; both need the mark this call wrote, so a call whose mark a later finish replaced
   * meanwhile changes nothing and answers `busy`. A row a completion revived meanwhile is left as it is, and a row whose last
   * delete was unresolved less than `unresolvedDeleteGraceMs` ago answers `busy` without a delete. `lockWaitMs`
   * shortens every lock wait below the repository's own bound.
   */
  finishRelease(
    tenantId: string,
    asset: QuarantinedImageAsset,
    removeObject: () => Promise<QuarantinedImageObjectRemoval>,
    now: string,
    lockWaitMs?: number,
  ): Promise<QuarantinedImageReleaseEnd>;
  /** Records a failed removal of these released rows, so they and their workspace move behind the others. */
  markReleaseAttempted(tenantId: string, assets: readonly QuarantinedImageAsset[], now: string, boundMs?: number): Promise<void>;
  /**
   * The workspaces holding rows a `sweep` selects, the one waiting longest first, by the time of a row's last failed
   * removal or else its creation.
   */
  listTenantIdsToSweep(createdBefore: string, now: string, limit: number, boundMs?: number): Promise<string[]>;
  /**
   * Under the lock of the key, records a presigned upload unless the key already started `uploadsPerKey` uploads
   * created after `countedAfter`.
   */
  recordUpload(tenantId: string, upload: QuarantinedImageUpload, countedAfter: string): Promise<QuarantinedImageUploadRecord>;
  findUpload(tenantId: string, objectKey: string): Promise<(QuarantinedImageUpload & { completed: QuarantinedImageUploadResult | null }) | null>;
  /** Concurrent completions can read different candidate bytes, so only the first result is kept and every caller answers it. */
  markUploadCompleted(tenantId: string, objectKey: string, completed: QuarantinedImageUploadResult): Promise<QuarantinedImageUploadResult | null>;
  /**
   * Ordered like `listTenantIdsToSweep`; so are the uploads and publications listed for one workspace. An upload is due
   * for its first delete once created before `createdBefore`, and for its second once that first delete succeeded before
   * `deletedBefore`.
   */
  listTenantIdsWithUploadsBefore(createdBefore: string, deletedBefore: string, limit: number, boundMs?: number): Promise<string[]>;
  listUploadsBefore(tenantId: string, createdBefore: string, deletedBefore: string, limit: number, boundMs?: number): Promise<QuarantinedImageUploadDue[]>;
  /** Records the first successful delete of the candidate; the record stays for the second. */
  markUploadDeleted(tenantId: string, objectKey: string, now: string, boundMs?: number): Promise<void>;
  deleteUpload(tenantId: string, objectKey: string, boundMs?: number): Promise<void>;
  /** Records failed removals, so these uploads move behind the others. */
  markUploadsAttempted(tenantId: string, objectKeys: readonly string[], now: string, boundMs?: number): Promise<void>;
  /** Commits, on its own, the intent of an approval attempt to write the public copies of these images. */
  recordPublications(tenantId: string, attemptId: string, images: readonly ProposalImageReference[], startedAt: string): Promise<void>;
  /** Records whose last unresolved delete, or else whose start, lies before `startedBefore`. */
  listTenantIdsWithPublicationsBefore(startedBefore: string, limit: number, boundMs?: number): Promise<string[]>;
  listPublicationsBefore(tenantId: string, startedBefore: string, limit: number, boundMs?: number): Promise<ProposalImagePublication[]>;
  /** Records a failed removal, so the publication record moves behind the others. */
  markPublicationAttempted(tenantId: string, attemptId: string, image: ProposalImageReference, now: string, boundMs?: number): Promise<void>;
}

export interface QuarantinedImageLocks extends QuarantinedImageLiveUse {
  lockForPublication(tenantId: string, apiKeyId: string, image: ProposalImageReference): Promise<QuarantinedImageAsset | null>;
  claimPublications(tenantId: string, attemptId: string, images: readonly ProposalImageReference[]): Promise<boolean>;
  lockPublication(
    tenantId: string,
    attemptId: string,
    image: ProposalImageReference,
    dueBefore?: string,
  ): Promise<{ deleteUnresolvedAt: string | null } | null>;
  /** Deletes every publication record of the attempt, so they disappear exactly when the transaction commits. */
  settlePublications(tenantId: string, attemptId: string): Promise<void>;
  deletePublication(tenantId: string, attemptId: string, image: ProposalImageReference): Promise<void>;
  deleteUnresolved(tenantId: string, image: ProposalImageReference): Promise<boolean>;
  /** Restarts the age bound of the record at `now`, after a write of its object that ended without a definite answer. */
  restartPublication(tenantId: string, attemptId: string, image: ProposalImageReference, now: string): Promise<void>;
  /** `null` clears the mark. */
  markDeleteUnresolved(tenantId: string, attemptId: string, image: ProposalImageReference, now: string | null): Promise<void>;
}

type CouponProposalInsertion = { kind: 'created'; coupon: Coupon } | { kind: 'code_taken' };

export interface CouponProposalRepository {
  /** `FOR SHARE`: a staff edit or removal of a named product waits for the proposal; two proposals naming it do not. */
  lockProducts(tenantId: string, productIds: readonly string[]): Promise<string[]>;
  codeFree(tenantId: string, code: string): Promise<boolean>;
  insert(tenantId: string, coupon: Coupon, event: CouponEvent): Promise<CouponProposalInsertion>;
  findById(tenantId: string, id: string): Promise<Coupon | null>;
  archive: CouponManagementRepository['archive'];
}

export interface ChangeProposalRepositories {
  products: ProductRepository & ProductMetadataRepository & ProductPublicationRepository & ProductBatchReader;
  prices: ProductPriceRepository;
  tenants: Pick<TenantRepository, 'findSettings' | 'changeSettings'>;
  downloadAssets: Pick<ProductDownloadAssetRepository, 'listByProduct' | 'listReadyByProduct'>;
  spaces: Pick<SpaceRepository, 'list' | 'findById'>;
  courses: Pick<CourseRepository, 'findByIds' | 'findById' | 'create'> & CourseRenameRepository & CourseDescriptionRepository & CourseReachRepository & CourseArchiveRepository;
  modules: Pick<CourseModuleRepository, 'findByIds' | 'list'>;
  lessons: CourseLessonIdLookup & Pick<CourseLessonRepository, 'findByIds'>;
  structure: CourseStructureRepository;
  stock: StockRepository;
  productDrafts: ProductDraftRepository;
  salesLinks: SalesLinkRepository;
  changeProposals: ChangeProposalRepository;
  changeProposalEvents: ChangeProposalEventRepository;
  changeProposalGroups: ChangeProposalGroupRepository;
  targets: ChangeProposalTargetLocks;
  quarantinedImages: QuarantinedImageLocks;
  keyDownloadAttach: KeyDownloadAttachRepository;
  productFiles: ChangeProposalProductFiles;
  shipxSender: ShipxSenderStore;
  coupons: CouponProposalRepository;
}

export interface ChangeProposalPostCommitEffects {
  /** Runs after COMMIT; dropped when the transaction or the savepoint that deferred it rolls back. */
  defer(effect: () => Promise<void>): void;
}

export interface ChangeProposalTransactionScope {
  repositories: ChangeProposalRepositories;
  secretResolver: TenantSecretResolver;
  afterCommit: ChangeProposalPostCommitEffects;
  savepoint<T>(operation: (scope: ChangeProposalTransactionScope) => Promise<Result<T, AppError>>): Promise<Result<T, AppError>>;
}

/**
 * One database transaction over every repository a proposal operation reaches. `run` commits an ok result and
 * rolls back an error; `dryRun` always rolls back. Non-database effects go through `afterCommit`.
 */
export interface ChangeProposalTransaction {
  /** `lockWaitMs` shortens every lock wait of the transaction below its own bound. */
  run<T>(
    tenantId: string,
    operation: (scope: ChangeProposalTransactionScope) => Promise<Result<T, AppError>>,
    options?: { lockWaitMs?: number },
  ): Promise<Result<T, AppError>>;
  /** With `groupId`, at most one dry run of that group runs at a time; a second one answers busy. */
  dryRun<T>(
    tenantId: string,
    operation: (scope: ChangeProposalTransactionScope) => Promise<Result<T, AppError>>,
    options?: { groupId?: string },
  ): Promise<Result<T, AppError>>;
}

export interface ErasedAddressEvidence {
  emailHmac: string;
  erasedAt: string | null;
  memberId: string | null;
  contactId: string | null;
  placeholder: string | null;
}

export interface BackfillDeliveryCandidate {
  id: string;
  sesMessageId: string | null;
  email: string;
  createdAt: string;
  ownerId: string | null;
  ownerDeletedAt: string | null;
  liveOwner: boolean;
  erasedSubject: boolean;
}

export interface BackfillDeliveryCandidates {
  marketing: (BackfillDeliveryCandidate & { contactId: string | null })[];
  transactional: BackfillDeliveryCandidate[];
}

export type BackfillPageMode = { apply: false } | { apply: true; audit(changed: number, suppressions?: number): PlatformAuditEvent };

export type BackfillPageResult<Position, Counts = unknown> = ({ changed: number; next: Position | null; busy?: never } & Counts)
  | { changed: 0; next: Position | null; busy: true };

export interface ErasedAddressBackfillRepository {
  listTenantIds(input: { tenantId: string | null; afterId: string | null; createdAtOrBefore: string; limit: number }): Promise<string[]>;
  checkAddressKey(tenantId: string, hmac: EmailHmac): Promise<'matches' | 'mismatch' | 'unverified'>;
  readSnapshot<T>(tenantId: string, read: (snapshot: {
    readEvidence(): Promise<ErasedAddressEvidence[]>;
    readDeliveryCandidates(): Promise<BackfillDeliveryCandidates>;
  }) => Promise<T>): Promise<T>;
  scrubInboxPage(tenantId: string, matcher: {
    matches(event: MarketingSesCorrelation, delivery?: { kind: 'marketing' | 'transactional'; id: string }): boolean;
    matchesAddress(email: string): boolean;
    hmac: EmailHmac;
  }, mode: BackfillPageMode, afterId: string | null):
    Promise<BackfillPageResult<string, { deferred: number }>>;
  scrubEventPage(tenantId: string, kind: 'marketing' | 'transactional', refIds: string[], after: ErasureBackfillEventPosition | null, mode: BackfillPageMode,
    addresses: { hmac: EmailHmac; erasedKeys: ReadonlySet<string> }):
    Promise<BackfillPageResult<ErasureBackfillEventPosition, { suppressions: number }>>;
  scrubSuppressionKeys(tenantId: string, keys: string[], mode: BackfillPageMode): Promise<number>;
}

export interface BackfillCursorCodec {
  seal(cursor: ErasureBackfillCursor): string;
  open(token: string): unknown;
}
