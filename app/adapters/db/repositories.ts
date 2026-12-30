import { domainOwnershipVerifiedAt, expiredPendingDomainCondition, expirePendingDomain, recordDomainOwnership } from './tenant-domain-expiry.js';
import { createSurfaceAssignmentRepository, lockSurfaceWorkspace, reconcileSurfaceAssignments } from './surface-assignment-repository.js';
import { cancelOwnedQueuedSends, eraseMemberSendSubjects, markOwnerSendsRedacted, markSendsByAddressOrConsent } from './email-send-erasure.js';
import { failPendingFreeCheckoutsOfErasedBuyer } from './free-checkout-fulfilment-erasure.js';
import { lockEmailEventErasure, scrubMemberEmailEvents } from './email-event-erasure.js';
import { metaCapiConsentEvidence, metaCapiOutbox } from './meta-capi-schema.js';
import { orderRefundJobs } from './order-refund-job-schema.js';
import { lockActiveCourses } from './course-reference-lock.js';
import { normalizeOrderDates, orderSoldAtSql, subscriptionOrderCreatedAt } from './order-dates.js';
import { createOrderVatDecisionRepository } from './order-vat-decisions.js';
import { surveyResponses } from './survey-schema.js';
import { erasedPersonalizationLines, erasedPurchasePersonalizations, linesHavePersonalization, purchaseHasPersonalizations } from './personalization-erasure.js';
import { DEFAULT_PARCEL_TEMPLATE, SES_CREDENTIAL_KEYS, isSameMoment, lessonEditionSchema, orderProviderIdentifiers, storedProductCompliance, type StoredProductCompliance } from '#core/domain/index.js';
import { assignmentsAfterRemoval, assignmentsAfterVerification } from '#core/domain/surface-domain.js';
import { certificateAdmissionNameSchema } from '#core/domain/custom-domain.js';
import { eraseMarketingDeliveryPayloads } from './marketing-delivery-erasure.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { eraseBuyerConversations } from './buyer-conversation-erasure.js';
import { eraseWorkspaceOAuth2 } from './oauth2.js';
import { and, asc, desc, eq, exists, getTableColumns, gt, gte, ilike, inArray, isNotNull, isNull, lt, ne, notExists, or, sql, type SQL } from 'drizzle-orm';

import migrationJournal from '../../drizzle/meta/_journal.json' with { type: 'json' };
import committedFingerprint from '../../drizzle/meta/schema-fingerprint.json' with { type: 'json' };

import {
  ACCESS_RETAINING_ORDER_STATUSES,
  crossBorderVatSettingsSchema,
  type CrossBorderVatSettings,
  SMOKE_TENANT_ID,
  SUBSCRIPTION_GRACE_DAYS,
  applySpaceEventChange,
  computeCourseModuleName,
  effectiveStaffGrant,
  isDpdShipping,
  billingDataSchema,
  effectiveInvoiceBilling,
  orderBillingDataSchema,
  organizationRoleSchema,
  courseLessonSchema,
  lessonAttachmentSchema,
  courseModuleSchema,
  courseSchema,
  entityHistoryEntrySchema,
  dmConversationSchema,
  dmConversationStateSchema,
  dmMessageSchema,
  dmReportSchema,
  dnsRecordSchema,
  domainDnsRecordSchema,
  memberCourseProgressSchema,
  memberEventSchema,
  memberGrantSchema,
  memberSubscriptionSchema,
  normalizeEmail,
  tenantSchema,
  checkoutAppearanceSchema,
  storedShippingRatesSchema,
  notificationSchema,
  orderSchema,
  ok,
  orderLabel,
  orderListItemSchema,
  paidWithoutGrantRowSchema,
  productPriceSchema,
  productDownloadAssetSchema,
  postSchema,
  postReportSchema,
  REACTION_EMOJIS,
  reactionSummarySchema,
  spaceEventSchema,
  spaceEventRsvpSchema,
  spaceSchema,
  productGrantSchema,
  productSchema,
  staffRoleSchema,
  tenantApiKeySchema,
  tenantSecretSchema,
  tenantTeamMemberSchema,
  tenantTeamOrganizationSchema,
  ORGANIZATION_DERIVED_STAFF_ROLE,
  termsConsentSchema,
  type AppError,
  type Course,
  type CourseLesson,
  type CourseLessonOutline,
  type LessonAttachment,
  type CourseModule,
  type CheckoutConsentCapture,
  type DmConversation,
  type DmConversationState,
  type DmMessage,
  type MemberCourseProgress,
  type MemberGrant,
  type DmBlockDirections,
  type DmReport,
  type MemberSubscription,
  type Membership,
  type Notification,
  type Order,
  type OrderListItem,
  type ProductPrice,
  type ProductDownloadAsset,
  type Post,
  type PostReport,
  type Product,
  type ReactionSummary,
  type Result,
  type Space,
  type SpaceEvent,
  type SpaceEventRsvp,
  type ProductGrant,
  type StaffRole,
  type Tenant,
  type TenantApiKey,
  type TenantDomain,
  type TenantSecret,
  type TenantSettings,
} from '#core/domain/index.js';
import type {
  AccountAvatarRepository,
  AccountAvatarTenantReader,
  AvatarSourceReader,
  CourseLessonIdLookup,
  CourseLessonRepository,
  LessonAttachmentRepository,
  CourseModuleRepository,
  CourseRepository,
  CourseArchiveRepository,
  CourseRenameRepository,
  CheckoutConsentCaptureRepository,
  DevEmailReader,
  DevMagicLinkReader,
  DevSinkPurge,
  DmConversationRepository,
  DmConversationStateRepository,
  DmMessageRepository,
  DmReportRepository,
  MemberBlockRepository,
  EntityVersionRepository,
  StoredEntityVersion,
  HealthPort,
  EmailHmac,
  MemberErasurePort,
  MemberRepository,
  MemberCourseProgressRepository,
  MemberSubscriptionRepository,
  NotificationRepository,
  OrderRepository,
  OrderDetailRepository,
  MemberOrderListReader,
  OrderListItemReader,
  PaymentRefundRepository,
  ProductPriceRepository,
  ProductDownloadAssetRepository,
  PostRepository,
  PostReportRepository,
  PostSearchRow,
  PurchaseRepository,
  ProductGrantRepository,
  ProductMetadataRepository,
  ProductPublicationRepository,
  PaymentEventClaim,
  ProcessedPaymentEventRepository,
  ProductRepository,
  ProductBatchReader,
  OnboardingStateRepository,
  PostReactionRepository,
  SpaceEventRepository,
  SpaceEventRsvpRepository,
  SpaceRepository,
  SpaceSeenRepository,
  SpaceSubscriptionRepository,
  AccountIdentityReader,
  AccountSecurityReader,
  TenantAccessReader,
  TenantApiKeyRepository,
  TenantDirectory,
  CertificateAdmissionDirectory,
  TenantDomainEventRepository,
  TenantDomainRepository,
  TenantRepository,
  TenantSettingsPatch,
  TenantSecretRepository,
  TenantSecretScanPort,
  TenantTeamRepository,
  TermsConsentRepository,
  ThreadSubscriptionRepository,
  UserDisplayReader,
  ApiKeyRateLimitRepository,
  PublicRateLimitReader,
  PublicRateLimitRepository,
} from '#core/server/index.js';

import { oweKeyFileDeletions } from './key-download-files.js';
import { busyAfterRollback } from './change-proposal-bounds.js';
import { withIndependentConnection, type Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import { undefinedRelation, uniqueViolation } from './pg-errors.js';
import { appendGrantMemberEvent, appendMemberEvent } from './member-events.js';
import { insertFanoutJob } from './notification-fanout-jobs.js';
import { createNotificationFanoutBatchRepository } from './notification-fanout-batches.js';
import { buildPrefixTsquery } from './post-search-query.js';
import { fingerprintHash, introspectSchema, shortFingerprint } from './schema-fingerprint.js';
import {
  accountEmailChangeRequests,
  account,
  consents,
  checkoutSnapshots,
  checkoutConsentCaptures,
  couponCheckoutSessions,
  couponRedemptions,
  coupons,
  courseLessons,
  lessonAttachments,
  courseModules,
  courses,
  devEmails,
  devMagicLinks,
  dmConversations,
  dmConversationStates,
  dmMessages,
  dmReports,
  memberBlocks,
  emailEvents,
  emailOutbox,
  erasedMemberImports,
  entityVersions,
  invoices,
  memberCourseProgress,
  memberErasureRequestEvents,
  memberErasureRequests,
  members,
  memberSubscriptions,
  marketingConsents,
  notifications,
  notificationFanoutJobs,
  orders,
  postReactions,
  postReportEvents,
  postReports,
  posts,
  productGrants,
  productPrices,
  productDownloadAssets,
  downloadCopies,
  processedPaymentEvents,
  providerCustomerOwners,
  salesLinks,
  products,
  spaces,
  pushDevices,
  staffListLayouts,
  suppressions,
  spaceEventRsvps,
  spaceEvents,
  spaceSeenMarks,
  spaceSubscriptions,
  organizationMembers,
  organizations,
  tenantAdmins,
  tenantAdminInvitations,
  tenantApiKeys,
  apiKeyRateLimitBuckets,
  rateLimitBuckets,
  tenantDomainEvents,
  tenantDomains,
  tenantSecrets,
  tenants,
  tenantAuditEvents,
  threadSubscriptions,
  twoFactor,
  user,
} from './schema.js';
import { orderShipments } from './shipx-schema.js';

const parseStaffRole = (raw: string): StaffRole | null => {
  const parsed = staffRoleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};

const parseProduct = (product: Omit<Product, 'compliance'> & { compliance?: StoredProductCompliance | null }): Product => productSchema.parse(product);

export const lockProduct = async (tx: Db, tenantId: string, id: string): Promise<Product | null> => {
  // The strength the update itself takes; `for update` would also block the foreign-key checks of orders and stock events on this product.
  const [row] = await tx.select().from(products)
    .where(and(eq(products.tenantId, tenantId), eq(products.id, id))).for('no key update');
  return row === undefined ? null : parseProduct(row);
};

const parseLessonAttachment = (attachment: LessonAttachment): LessonAttachment =>
  lessonAttachmentSchema.parse(attachment);

const parseProductDownloadAsset = (asset: ProductDownloadAsset): ProductDownloadAsset =>
  productDownloadAssetSchema.parse(asset);

const parseGrant = (grant: ProductGrant): ProductGrant => productGrantSchema.parse(grant);

const parseOrder = (order: Order): Order => orderSchema.parse(normalizeOrderDates(order));

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const containsPattern = (value: string): string =>
  `%${value.replace(/[\\%_]/g, '\\$&')}%`;

const replaceEmailInText = (
  value: string,
  email: string,
  replacement: string,
): string =>
  value.replace(new RegExp(escapeRegExp(email), 'gi'), () => replacement);

const replaceEmailInJson = (
  value: unknown,
  email: string,
  replacement: string,
): unknown => {
  if (typeof value === 'string') {
    return replaceEmailInText(value, email, replacement);
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceEmailInJson(item, email, replacement));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        replaceEmailInText(key, email, replacement),
        replaceEmailInJson(item, email, replacement),
      ]),
    );
  }
  return value;
};

const replaceEmailInMeta = (
  value: Record<string, unknown>,
  email: string,
  replacement: string,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      replaceEmailInText(key, email, replacement),
      replaceEmailInJson(item, email, replacement),
    ]),
  );

export const parseLesson = (
  lesson: Omit<CourseLesson, 'durationMinutes'> & { durationMinutes: number | null },
): CourseLesson =>
  courseLessonSchema.parse({ ...lesson, durationMinutes: lesson.durationMinutes ?? undefined });

const courseLessonOutlineSchema = courseLessonSchema.omit({ contents: true });

const parseLessonOutline = (
  lesson: Omit<CourseLessonOutline, 'durationMinutes'> & { durationMinutes: number | null },
): CourseLessonOutline =>
  courseLessonOutlineSchema.parse({ ...lesson, durationMinutes: lesson.durationMinutes ?? undefined });

export const parseModule = (module: Omit<CourseModule, 'name'>): CourseModule =>
  courseModuleSchema.parse({
    ...module,
    name: computeCourseModuleName(module.prefix, module.title.trim()),
  });

export const parseCourse = (course: Course): Course => courseSchema.parse({
  ...course,
  archivedAt: course.archivedAt ? new Date(course.archivedAt).toISOString() : null,
});

const parseProgress = (progress: MemberCourseProgress): MemberCourseProgress =>
  memberCourseProgressSchema.parse(progress);

const parseMemberGrant = (grant: MemberGrant): MemberGrant => memberGrantSchema.parse(grant);

const parsePost = (post: typeof posts.$inferSelect): Post => postSchema.parse(post);
const parsePostReport = (report: typeof postReports.$inferSelect): PostReport =>
  postReportSchema.parse(report);

/**
 * Thread pagination cursors are `createdAt|id` tuples: a bare timestamp
 * cursor would skip or repeat root posts created in the same millisecond.
 */
const threadCursor = (post: { createdAt: string; id: string }): string => `${post.createdAt}|${post.id}`;

const parseThreadCursor = (cursor: string): { createdAt: string; id: string } => {
  const separator = cursor.indexOf('|');
  return separator === -1
    ? { createdAt: cursor, id: '' }
    : { createdAt: cursor.slice(0, separator), id: cursor.slice(separator + 1) };
};

const countThreadReplies = async (
  db: Db,
  tenantId: string,
  rootPostIds: string[],
): Promise<Map<string, number>> => {
  if (rootPostIds.length === 0) return new Map();
  const counts = await db
    .select({ rootPostId: posts.rootPostId, value: sql<number>`count(*)::int` })
    .from(posts)
    .where(
      and(
        eq(posts.tenantId, tenantId),
        inArray(posts.rootPostId, rootPostIds),
        sql`${posts.id} <> ${posts.rootPostId}`,
        isNull(posts.deletedAt),
      ),
    )
    .groupBy(posts.rootPostId);
  return new Map(counts.map((row) => [row.rootPostId, row.value]));
};

const parseSpace = (space: typeof spaces.$inferSelect): Space => spaceSchema.parse(space);

const parseNotification = (notification: typeof notifications.$inferSelect): Notification =>
  notificationSchema.parse(notification);

const notificationCursor = (notification: { createdAt: string; id: string }): string =>
  `${notification.createdAt}|${notification.id}`;

const parseNotificationCursor = (cursor: string): { createdAt: string; id: string } => {
  const separator = cursor.indexOf('|');
  return {
    createdAt: cursor.slice(0, separator),
    id: cursor.slice(separator + 1),
  };
};

const parseApiKey = (apiKey: TenantApiKey): TenantApiKey => tenantApiKeySchema.parse(apiKey);

const parseSecret = (row: typeof tenantSecrets.$inferSelect): TenantSecret =>
  tenantSecretSchema.parse(row);

export const createProductRepository = (
  db: Db,
): ProductRepository & ProductBatchReader & ProductMetadataRepository & ProductPublicationRepository => ({
  listByTenant: async (tenantId) =>
    (await db.select().from(products).where(eq(products.tenantId, tenantId)).orderBy(asc(products.createdAt), asc(products.id))).map(
      parseProduct,
    ),
  listPublishedByTenant: async (tenantId) =>
    (
      await db
        .select()
        .from(products)
        .where(and(eq(products.tenantId, tenantId), eq(products.published, true)))
        .orderBy(asc(products.createdAt), asc(products.id))
    ).map(parseProduct),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseProduct(row) : null;
  },
  findByIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    return (
      await db
        .select()
        .from(products)
        .where(and(eq(products.tenantId, tenantId), inArray(products.id, ids)))
    ).map(parseProduct);
  },
  create: async (tenantId, product, options = {}) => {
    try {
      return await db.transaction(async (tx) => {
        const active = await lockActiveCourses(tx, tenantId, product.accessItems.map((item) => item.courseId));
        if (!active && options.archivedCourses !== 'write') return 'course_unavailable';
        await tx.insert(products).values({
          id: product.id,
          tenantId,
          type: product.type,
          slug: product.slug,
          title: product.title,
          description: product.description,
          coverUrl: product.coverUrl,
          images: product.images ?? [],
          visibility: product.visibility,
          salesChannel: product.salesChannel,
          deliveryMethod: product.deliveryMethod,
          parcelTemplate: product.parcelTemplate ?? DEFAULT_PARCEL_TEMPLATE,
          compliance: storedProductCompliance(product.compliance),
          personalization: product.personalization ?? null,
          variantGroup: product.variantGroup ?? null,
          variantLabel: product.variantLabel ?? null,
          variantPosition: product.variantPosition ?? null,
          priceCents: product.priceCents,
          vatRate: product.vatRate ?? null,
          vatExemptionBasis: product.vatExemptionBasis ?? null,
          currency: product.currency,
          published: product.published,
          accessItems: product.accessItems,
          checkoutConsentDefinitionIds: product.checkoutConsentDefinitionIds ?? [],
          legacyId: product.legacyId,
          createdAt: product.createdAt,
        });
        return 'created';
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (uniqueViolation(cause, 'products_tenant_slug_uidx')) return 'slug_taken';
      throw cause;
    }
  },
  update: async (tenantId, id, decide) => db.transaction(async (tx) => {
    const current = await lockProduct(tx, tenantId, id);
    if (current === null) return null;
    const decided = decide(current);
    if (!decided.ok) return decided;
    const { product, version } = decided.value;
    await insertEntityVersion(tx, tenantId, version);
    const rows = await tx
      .update(products)
      .set({
        title: product.title,
        description: product.description,
        coverUrl: product.coverUrl,
        ...(product.images === undefined ? {} : { images: product.images }),
        visibility: product.visibility,
        ...(product.salesChannel === undefined ? {} : { salesChannel: product.salesChannel }),
        deliveryMethod: product.deliveryMethod,
        parcelTemplate: product.parcelTemplate ?? DEFAULT_PARCEL_TEMPLATE,
        compliance: storedProductCompliance(product.compliance),
        ...(product.personalization === undefined ? {} : { personalization: product.personalization }),
        variantGroup: product.variantGroup ?? null,
        variantLabel: product.variantLabel ?? null,
        variantPosition: product.variantPosition ?? null,
        vatRate: product.vatRate ?? null,
        vatExemptionBasis: product.vatExemptionBasis ?? null,
      })
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
      .returning();
    const row = rows[0];
    return row ? ok(parseProduct(row)) : null;
  }, { isolationLevel: 'read committed' }),
  updateAccessItems: async (tenantId, id, accessItems, version, checkoutConsentDefinitionIds, options = {}) =>
    busyAfterRollback(() => db.transaction(async (tx) => {
      const submitted = typeof accessItems === 'function' ? [] : accessItems ?? [];
      const active = await lockActiveCourses(tx, tenantId, submitted.map((item) => item.courseId));
      if (!active && options.archivedCourses !== 'write') return 'course_unavailable';
      const current = await lockProduct(tx, tenantId, id);
      if (current === null) return null;
      const decided = typeof accessItems === 'function' ? accessItems(current) : accessItems;
      if (decided === null && checkoutConsentDefinitionIds === undefined) return ok(current);
      const previous = version?.(current);
      if (previous?.ok === false) return previous;
      if (previous) await insertEntityVersion(tx, tenantId, previous.value);
      const changes = {
        ...(decided === null ? {} : { accessItems: decided }),
        ...(checkoutConsentDefinitionIds === undefined ? {} : { checkoutConsentDefinitionIds }),
      };
      const rows = await tx
        .update(products)
        .set(changes)
        .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
        .returning();
      const row = rows[0];
      return row ? ok(parseProduct(row)) : null;
    }, { isolationLevel: 'read committed' }), 'busy' as const),
  publish: async (tenantId, id, decide) =>
    db.transaction(async (tx) => {
      const product = await lockProduct(tx, tenantId, id);
      if (product === null) return null;
      const activePrices = await tx.select().from(productPrices)
        .where(and(
          eq(productPrices.tenantId, tenantId),
          eq(productPrices.productId, id),
          eq(productPrices.active, true),
          eq(productPrices.imported, false),
        ))
        .orderBy(asc(productPrices.id)).for('share');
      const readyDownloads = await createProductDownloadAssetRepository(tx).listReadyByProduct(tenantId, id);
      const deliveringSpaces = await tx.select().from(spaces)
        .where(and(
          eq(spaces.tenantId, tenantId),
          isNull(spaces.archivedAt),
          eq(spaces.visibility, 'product'),
          sql`${spaces.productIds} @> ${JSON.stringify([id])}::jsonb`,
        ))
        .orderBy(asc(spaces.id)).for('share');
      const decided = decide({
        product,
        activePrices: activePrices.map(parseProductPrice),
        readyDownloads,
        spaces: deliveringSpaces.map(parseSpace),
      });
      if (!decided.ok) return decided;
      if (decided.value === 'keep') return ok({ product, changed: false });
      const [row] = await tx.update(products).set({ published: true })
        .where(and(eq(products.tenantId, tenantId), eq(products.id, id))).returning();
      return row === undefined ? null : ok({ product: parseProduct(row), changed: true });
    }, { isolationLevel: 'read committed' }),
  setPublished: async (tenantId, id, published) => {
    await db
      .update(products)
      .set({ published })
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)));
  },
  bumpContentVersion: async (tenantId) => {
    await db
      .update(tenants)
      .set({ contentVersion: sql`${tenants.contentVersion} + 1` })
      .where(eq(tenants.id, tenantId));
  },
});

export const createCourseRepository = (db: Db): CourseRepository & CourseArchiveRepository & CourseRenameRepository => ({
  list: async (tenantId) =>
    (await db.select().from(courses).where(eq(courses.tenantId, tenantId)).orderBy(asc(courses.createdAt))).map(
      parseCourse,
    ),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseCourse(row) : null;
  },
  findByIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    return (
      await db
        .select()
        .from(courses)
        .where(and(eq(courses.tenantId, tenantId), inArray(courses.id, ids)))
    ).map(parseCourse);
  },
  create: async (tenantId, course) => {
    await db.insert(courses).values({ ...course, tenantId });
  },
  rename: async (tenantId, courseId, name, version) => db.transaction(async (tx) => {
    await insertEntityVersion(tx, tenantId, version);
    const [saved] = await tx.update(courses).set({ name })
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).returning();
    return saved ? parseCourse(saved) : null;
  }),
  findStoredRenameState: async (tenantId, courseId) => {
    const [row] = await db.select({ name: courses.name, publiclyVisible: courses.publiclyVisible, archivedAt: courses.archivedAt }).from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).limit(1);
    return row ? { name: row.name, publiclyVisible: row.publiclyVisible, archived: row.archivedAt !== null } : null;
  },
  setArchived: async (tenantId, courseId, archivedAt, version) => db.transaction(async (tx) => {
    const [existing] = await tx.select().from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).for('update');
    if (existing === undefined) return { kind: 'not_found' };
    if (archivedAt !== null) {
      const references = await tx.select({ title: products.title }).from(products).where(and(
        eq(products.tenantId, tenantId),
        sql`${products.accessItems} @> ${JSON.stringify([{ courseId }])}::jsonb`,
      )).orderBy(asc(products.title), asc(products.id));
      if (references.length > 0) return { kind: 'referenced', productTitles: references.map((product) => product.title) };
    }
    if (Boolean(existing.archivedAt) === Boolean(archivedAt)) return { kind: 'saved', course: parseCourse(existing) };
    await insertEntityVersion(tx, tenantId, version);
    const [saved] = await tx.update(courses).set({ archivedAt })
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).returning();
    return saved ? { kind: 'saved', course: parseCourse(saved) } : { kind: 'not_found' };
  }, { isolationLevel: 'read committed' }),
  delete: async (tenantId, id) => {
    const rows = await db
      .delete(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)))
      .returning({ id: courses.id });
    return rows.length > 0;
  },
});

export const createCourseModuleRepository = (db: Db): CourseModuleRepository => ({
  list: async (tenantId) =>
    (
      await db
        .select()
        .from(courseModules)
        .where(eq(courseModules.tenantId, tenantId))
        .orderBy(asc(courseModules.createdAt))
    ).map(parseModule),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseModule(row) : null;
  },
  findByIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    return (
      await db
        .select()
        .from(courseModules)
        .where(and(eq(courseModules.tenantId, tenantId), inArray(courseModules.id, ids)))
    ).map(parseModule);
  },
  create: async (tenantId, module) => {
    await db.insert(courseModules).values({
      id: module.id,
      tenantId,
      courseIds: module.courseIds,
      title: module.title,
      prefix: module.prefix,
      chapters: module.chapters,
      legacyId: module.legacyId,
      createdAt: module.createdAt,
    });
  },
  delete: async (tenantId, id) => {
    const rows = await db
      .delete(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id)))
      .returning({ id: courseModules.id });
    return rows.length > 0;
  },
});

export const createCourseLessonRepository = (db: Db): CourseLessonRepository & CourseLessonIdLookup => ({
  list: async (tenantId) =>
    (
      await db
        .select()
        .from(courseLessons)
        .where(eq(courseLessons.tenantId, tenantId))
        .orderBy(asc(courseLessons.createdAt))
    ).map(parseLesson),
  listOutlines: async (tenantId) =>
    (
      await db
        .select({
          id: courseLessons.id,
          tenantId: courseLessons.tenantId,
          name: courseLessons.name,
          isPreview: courseLessons.isPreview,
          durationMinutes: courseLessons.durationMinutes,
          legacyId: courseLessons.legacyId,
          createdAt: courseLessons.createdAt,
        })
        .from(courseLessons)
        .where(eq(courseLessons.tenantId, tenantId))
        .orderBy(asc(courseLessons.createdAt))
    ).map(parseLessonOutline),
  listPreviews: async (tenantId) => {
    const [lessonRows, moduleRows] = await Promise.all([
      db
        .select({ id: courseLessons.id, name: courseLessons.name })
        .from(courseLessons)
        .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.isPreview, true)))
        .orderBy(asc(courseLessons.createdAt)),
      db
        .select({ courseIds: courseModules.courseIds, chapters: courseModules.chapters })
        .from(courseModules)
        .where(eq(courseModules.tenantId, tenantId))
        .orderBy(asc(courseModules.createdAt)),
    ]);
    const lessonById = new Map(lessonRows.map((lesson) => [lesson.id, lesson]));
    const seen = new Set<string>();
    const previews = [];
    for (const module of moduleRows) {
      for (const chapter of module.chapters) {
        for (const content of chapter.contents) {
          const lesson = lessonById.get(content.lessonId);
          if (lesson === undefined) continue;
          for (const courseId of module.courseIds) {
            const key = `${courseId}:${lesson.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            previews.push({ ...lesson, courseId });
          }
        }
      }
    }
    return previews;
  },
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseLesson(row) : null;
  },
  findByIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    return (
      await db
        .select()
        .from(courseLessons)
        .where(and(eq(courseLessons.tenantId, tenantId), inArray(courseLessons.id, ids)))
    ).map(parseLesson);
  },
  existingIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    return (
      await db
        .select({ id: courseLessons.id })
        .from(courseLessons)
        .where(and(eq(courseLessons.tenantId, tenantId), inArray(courseLessons.id, ids)))
    ).map((row) => row.id);
  },
  create: async (tenantId, lesson) => {
    await db.insert(courseLessons).values({ ...lesson, tenantId });
  },
  delete: async (tenantId, id) => {
    const rows = await db
      .delete(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)))
      .returning({ id: courseLessons.id });
    return rows.length > 0;
  },
});

export const createLessonAttachmentRepository = (db: Db): LessonAttachmentRepository => ({
  create: async (tenantId, attachment) => {
    await db.insert(lessonAttachments).values({ ...attachment, tenantId });
  },
  findById: async (tenantId, attachmentId) => {
    const rows = await db
      .select()
      .from(lessonAttachments)
      .where(and(eq(lessonAttachments.tenantId, tenantId), eq(lessonAttachments.id, attachmentId)))
      .limit(1);
    const row = rows[0];
    return row ? parseLessonAttachment(row) : null;
  },
  listByLesson: async (tenantId, lessonId) =>
    (
      await db
        .select()
        .from(lessonAttachments)
        .where(and(
          eq(lessonAttachments.tenantId, tenantId),
          eq(lessonAttachments.lessonId, lessonId),
        ))
        .orderBy(asc(lessonAttachments.createdAt))
    ).map(parseLessonAttachment),
  listReadyByLesson: async (tenantId, lessonId) =>
    (
      await db
        .select()
        .from(lessonAttachments)
        .where(and(
          eq(lessonAttachments.tenantId, tenantId),
          eq(lessonAttachments.lessonId, lessonId),
          eq(lessonAttachments.status, 'ready'),
        ))
        .orderBy(asc(lessonAttachments.createdAt))
    ).map(parseLessonAttachment),
  markReady: async (tenantId, attachmentId, sizeBytes) => {
    const rows = await db
      .update(lessonAttachments)
      .set({ status: 'ready', sizeBytes })
      .where(and(eq(lessonAttachments.tenantId, tenantId), eq(lessonAttachments.id, attachmentId)))
      .returning();
    const row = rows[0];
    return row ? parseLessonAttachment(row) : null;
  },
  delete: async (tenantId, attachmentId) => {
    const rows = await db
      .delete(lessonAttachments)
      .where(and(eq(lessonAttachments.tenantId, tenantId), eq(lessonAttachments.id, attachmentId)))
      .returning({ id: lessonAttachments.id });
    return rows.length > 0;
  },
});

export const createProductDownloadAssetRepository = (db: Db): ProductDownloadAssetRepository => ({
  create: async (tenantId, asset) => {
    await db.insert(productDownloadAssets).values({ ...asset, tenantId });
  },
  findById: async (tenantId, assetId) => {
    const rows = await db
      .select()
      .from(productDownloadAssets)
      .where(and(eq(productDownloadAssets.tenantId, tenantId), eq(productDownloadAssets.id, assetId)))
      .limit(1);
    const row = rows[0];
    return row ? parseProductDownloadAsset(row) : null;
  },
  listByProduct: async (tenantId, productId) =>
    (
      await db
        .select()
        .from(productDownloadAssets)
        .where(and(
          eq(productDownloadAssets.tenantId, tenantId),
          eq(productDownloadAssets.productId, productId),
        ))
        .orderBy(asc(productDownloadAssets.createdAt))
    ).map(parseProductDownloadAsset),
  listReadyByProduct: async (tenantId, productId) =>
    (
      await db
        .select()
        .from(productDownloadAssets)
        .where(and(
          eq(productDownloadAssets.tenantId, tenantId),
          eq(productDownloadAssets.productId, productId),
          eq(productDownloadAssets.status, 'ready'),
        ))
        .orderBy(asc(productDownloadAssets.createdAt))
    ).map(parseProductDownloadAsset),
  markReady: async (tenantId, assetId, sizeBytes, version) => db.transaction(async (tx) => {
    const scope = and(eq(productDownloadAssets.tenantId, tenantId), eq(productDownloadAssets.id, assetId));
    const [initial] = await tx.select().from(productDownloadAssets).where(scope);
    if (!initial) return null;
    await tx.select({ id: products.id }).from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, initial.productId))).for('update');
    const [asset] = await tx.select().from(productDownloadAssets).where(scope);
    if (!asset) return null;
    if (asset.status === 'ready') return parseProductDownloadAsset(asset);
    let lineageId = asset.id;
    let versionNumber = 1;
    if (version.replacesAssetId !== undefined) {
      const [replacement] = await tx.select().from(productDownloadAssets).where(and(
        eq(productDownloadAssets.tenantId, tenantId),
        eq(productDownloadAssets.productId, asset.productId),
        eq(productDownloadAssets.id, version.replacesAssetId),
        eq(productDownloadAssets.status, 'ready'),
      ));
      if (!replacement) return null;
      lineageId = replacement.lineageId;
      const [latest] = await tx.select().from(productDownloadAssets).where(and(
        eq(productDownloadAssets.tenantId, tenantId),
        eq(productDownloadAssets.productId, asset.productId),
        eq(productDownloadAssets.lineageId, lineageId),
      )).orderBy(desc(productDownloadAssets.versionNumber)).limit(1);
      versionNumber = (latest?.versionNumber ?? 0) + 1;
      await tx.update(productDownloadAssets).set({ supersededAt: version.now }).where(and(
        eq(productDownloadAssets.tenantId, tenantId),
        eq(productDownloadAssets.productId, asset.productId),
        eq(productDownloadAssets.lineageId, lineageId),
        eq(productDownloadAssets.status, 'ready'),
        isNull(productDownloadAssets.supersededAt),
      ));
    }
    const [ready] = await tx.update(productDownloadAssets)
      .set({ status: 'ready', sizeBytes, lineageId, versionNumber, versionNote: version.versionNote, replacesAssetId: null })
      .where(scope).returning();
    return ready ? parseProductDownloadAsset(ready) : null;
  }, { isolationLevel: 'read committed' }),
  delete: async (tenantId, assetId) => db.transaction(async (tx) => {
    const scope = and(eq(productDownloadAssets.tenantId, tenantId), eq(productDownloadAssets.id, assetId));
    const [initial] = await tx.select().from(productDownloadAssets).where(scope);
    if (!initial) return false;
    await tx.select({ id: products.id }).from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, initial.productId))).for('update');
    const [deleted] = await tx.delete(productDownloadAssets).where(scope).returning();
    if (!deleted) return false;
    await oweKeyFileDeletions(tx, tenantId, [deleted], new Date().toISOString());
    if (deleted.status === 'ready' && deleted.supersededAt === null) {
      const [latest] = await tx.select().from(productDownloadAssets).where(and(
        eq(productDownloadAssets.tenantId, tenantId),
        eq(productDownloadAssets.productId, deleted.productId),
        eq(productDownloadAssets.lineageId, deleted.lineageId),
        eq(productDownloadAssets.status, 'ready'),
      )).orderBy(desc(productDownloadAssets.versionNumber)).limit(1);
      if (latest) await tx.update(productDownloadAssets).set({ supersededAt: null }).where(and(
        eq(productDownloadAssets.tenantId, tenantId), eq(productDownloadAssets.id, latest.id),
      ));
    }
    return true;
  }, { isolationLevel: 'read committed' }),
});

/**
 * Window functions run after `WHERE` and before `LIMIT`, so the ordinal counts
 * every version of the entity even when the page shows only the newest few.
 */
const versionOrdinal = sql<number>`cast(row_number() over (
  order by ${entityVersions.createdAt} asc, ${entityVersions.id} asc
) as int)`;

export const createEntityVersionRepository = (db: Db): EntityVersionRepository => ({
  list: async (tenantId, query) =>
    (
      await db
        .select({
          id: entityVersions.id,
          entityKind: entityVersions.entityKind,
          entityId: entityVersions.entityId,
          ordinal: versionOrdinal,
          schemaVersion: entityVersions.schemaVersion,
          createdAt: entityVersions.createdAt,
          createdBy: entityVersions.createdBy,
          editionNumber: entityVersions.editionNumber,
          editionNote: entityVersions.editionNote,
          editionMarkedAt: entityVersions.editionMarkedAt,
        })
        .from(entityVersions)
        .where(
          and(
            eq(entityVersions.tenantId, tenantId),
            eq(entityVersions.entityKind, query.entityKind),
            eq(entityVersions.entityId, query.entityId),
          ),
        )
        .orderBy(desc(entityVersions.createdAt), desc(entityVersions.id))
        .limit(query.limit)
        .offset(query.offset ?? 0)
    ).map((row) => entityHistoryEntrySchema.parse({ ...row, edition: row.editionNumber === null ? null : {
      versionId: row.id, number: row.editionNumber, note: row.editionNote, markedAt: row.editionMarkedAt,
    } })),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(entityVersions)
      .where(and(eq(entityVersions.tenantId, tenantId), eq(entityVersions.id, id)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const [counted] = await db
      .select({ ordinal: sql<number>`cast(count(*) as int)` })
      .from(entityVersions)
      .where(
        and(
          eq(entityVersions.tenantId, tenantId),
          eq(entityVersions.entityKind, row.entityKind),
          eq(entityVersions.entityId, row.entityId),
          sql`(${entityVersions.createdAt}, ${entityVersions.id}) <= (${row.createdAt}, ${row.id})`,
        ),
      );
    const record: StoredEntityVersion = {
      id: row.id,
      entityKind: row.entityKind,
      entityId: row.entityId,
      ordinal: counted?.ordinal ?? 1,
      edition: row.editionNumber === null ? null : lessonEditionSchema.parse({ versionId: row.id, number: row.editionNumber, note: row.editionNote, markedAt: row.editionMarkedAt }),
      schemaVersion: row.schemaVersion,
      payload: row.payload,
      createdAt: row.createdAt,
      createdBy: row.createdBy,
    };
    return record;
  },
});

export const createUserDisplayReader = (db: Db): UserDisplayReader => ({
  findDisplayNames: async (tenantId, userIds) => {
    if (userIds.length === 0) return new Map();
    const rows = await db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(
        and(
          inArray(user.id, userIds),
          or(
            exists(
              db
                .select({ id: tenantAdmins.id })
                .from(tenantAdmins)
                .where(
                  and(eq(tenantAdmins.tenantId, tenantId), eq(tenantAdmins.userId, user.id)),
                ),
            ),
            exists(
              db
                .select({ id: members.id })
                .from(members)
                .where(and(eq(members.tenantId, tenantId), eq(members.userId, user.id))),
            ),
          ),
        ),
      );
    return new Map(
      rows.map((row) => [row.id, row.name.trim().length > 0 ? row.name.trim() : row.email]),
    );
  },
});

export const createAvatarSourceReader = (db: Db): AvatarSourceReader => ({
  listAvatarSources: async (tenantId, userIds) => {
    if (userIds.length === 0) return [];
    const rows = await db
      .select({
        userId: user.id,
        image: members.avatarUrl,
      })
      .from(user)
      .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.userId, user.id)))
      .where(
        and(
          inArray(user.id, userIds),
          or(
            isNotNull(members.id),
            exists(
              db
                .select({ id: tenantAdmins.id })
                .from(tenantAdmins)
                .where(
                  and(eq(tenantAdmins.tenantId, tenantId), eq(tenantAdmins.userId, user.id)),
                ),
            ),
          ),
        ),
      );
    return rows.map((row) => ({
      userId: row.userId,
      image: row.image,
    }));
  },
});

export const createAccountAvatarRepository = (db: Db): AccountAvatarRepository => ({
  findState: async (tenantId, userId) => {
    const rows = await db
      .select({ image: members.avatarUrl, cleared: members.avatarCleared, bannedAt: members.bannedAt })
      .from(members)
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.userId, userId),
        isNull(members.deletedAt),
      ))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : { image: row.image, canImport: row.image === null && !row.cleared, bannedAt: row.bannedAt };
  },
  setAvatar: async (tenantId, userId, image) => {
    await db
      .update(members)
      .set({ avatarUrl: image, avatarCleared: false })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.userId, userId),
        isNull(members.deletedAt),
      ));
  },
  setAvatarIfMissing: async (tenantId, userId, image) => {
    const rows = await db
      .update(members)
      .set({ avatarUrl: image })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.userId, userId),
        isNull(members.avatarUrl),
        eq(members.avatarCleared, false),
        isNull(members.bannedAt),
        isNull(members.deletedAt),
      ))
      .returning({ id: members.id });
    return rows.length > 0;
  },
  removeAvatar: async (tenantId, userId) => {
    await db
      .update(members)
      .set({ avatarUrl: null, avatarCleared: true })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.userId, userId),
        isNull(members.deletedAt),
      ));
  },
});

export const createAccountAvatarTenantReader = (db: Db): AccountAvatarTenantReader => ({
  listTenantIdsForUser: async (userId) => {
    const rows = await db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        memberId: members.id,
        displayName: members.displayName,
        bannedAt: members.bannedAt,
        dmOptOutAt: members.dmOptOutAt,
        language: members.language,
        videoAutoplay: members.videoAutoplay,
      })
      .from(members)
      .innerJoin(tenants, eq(members.tenantId, tenants.id))
      .where(and(eq(members.userId, userId), isNull(members.deletedAt)))
      .orderBy(asc(tenants.slug));
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      staffRole: null,
      memberId: row.memberId,
      displayName: row.displayName,
      banned: row.bannedAt !== null,
      dmOptOut: row.dmOptOutAt !== null,
      language: row.language,
      videoAutoplay: row.videoAutoplay,
    }));
  },
});

const progressFromRow = (row: typeof memberCourseProgress.$inferSelect): MemberCourseProgress => parseProgress({
  ...row,
  lastViewedLessonId: row.lastViewedLessonId ?? undefined,
  lastViewedModuleId: row.lastViewedModuleId ?? undefined,
  lastViewedChapterId: row.lastViewedChapterId ?? undefined,
});

const progressOfPair = (tenantId: string, input: { memberId: string; courseId: string }) => and(
  eq(memberCourseProgress.tenantId, tenantId),
  eq(memberCourseProgress.memberId, input.memberId),
  eq(memberCourseProgress.courseId, input.courseId),
);

const progressPairTarget = [
  memberCourseProgress.tenantId,
  memberCourseProgress.memberId,
  memberCourseProgress.courseId,
];

const findProgressOfPair = async (
  db: Db,
  tenantId: string,
  input: { memberId: string; courseId: string },
): Promise<MemberCourseProgress | null> => {
  const rows = await db.select().from(memberCourseProgress).where(progressOfPair(tenantId, input)).limit(1);
  const row = rows[0];
  return row ? progressFromRow(row) : null;
};

export const createMemberCourseProgressRepository = (db: Db): MemberCourseProgressRepository => ({
  findByMemberAndCourse: async (tenantId, input) => findProgressOfPair(db, tenantId, input),
  listByMember: async (tenantId, memberId) => {
    const rows = await db
      .select()
      .from(memberCourseProgress)
      .where(
        and(
          eq(memberCourseProgress.tenantId, tenantId),
          eq(memberCourseProgress.memberId, memberId),
        ),
      );
    return rows.map(progressFromRow);
  },
  addCompletedLesson: async (tenantId, input) => db.transaction(async (tx) => {
    await tx
      .insert(memberCourseProgress)
      .values({
        id: input.id,
        tenantId,
        memberId: input.memberId,
        courseId: input.courseId,
        completedLessonIds: [],
        updatedAt: input.now,
      })
      .onConflictDoNothing({ target: progressPairTarget });
    const [locked] = await tx
      .select()
      .from(memberCourseProgress)
      .where(progressOfPair(tenantId, input))
      .limit(1)
      .for('update');
    if (locked === undefined) throw new Error('Progress create/read failed inside repository');
    if (locked.completedLessonIds.includes(input.lessonId)) return progressFromRow(locked);
    const [changed] = await tx
      .update(memberCourseProgress)
      .set({ completedLessonIds: [...locked.completedLessonIds, input.lessonId], updatedAt: input.now })
      .where(and(eq(memberCourseProgress.tenantId, tenantId), eq(memberCourseProgress.id, locked.id)))
      .returning();
    if (changed === undefined) throw new Error('Locked progress row vanished inside repository');
    await appendMemberEvent(tx, memberEventSchema.parse({
      id: `lesson-completion:${input.id}`,
      tenantId,
      memberId: changed.memberId,
      type: 'lesson-completion',
      payload: { courseId: changed.courseId, lessonId: input.lessonId },
      occurredAt: input.now,
    }));
    return progressFromRow(changed);
  }, { isolationLevel: 'read committed' }),
  setLastViewed: async (tenantId, input) => {
    const pointers = {
      ...(input.lessonId === undefined ? {} : { lastViewedLessonId: input.lessonId }),
      ...(input.moduleId === undefined ? {} : { lastViewedModuleId: input.moduleId }),
      ...(input.chapterId === undefined ? {} : { lastViewedChapterId: input.chapterId }),
    };
    const [row] = await db
      .insert(memberCourseProgress)
      .values({
        id: input.id,
        tenantId,
        memberId: input.memberId,
        courseId: input.courseId,
        ...pointers,
        completedLessonIds: [],
        updatedAt: input.now,
      })
      .onConflictDoUpdate({ target: progressPairTarget, set: { ...pointers, updatedAt: input.now } })
      .returning();
    if (row === undefined) throw new Error('Progress upsert returned no row inside repository');
    return progressFromRow(row);
  },
  update: async (tenantId, progress) => db.transaction(async (tx) => {
    const [current] = await tx
      .select({ completedLessonIds: memberCourseProgress.completedLessonIds })
      .from(memberCourseProgress)
      .where(and(eq(memberCourseProgress.tenantId, tenantId), eq(memberCourseProgress.id, progress.id)))
      .for('update');
    const rows = await tx
      .update(memberCourseProgress)
      .set({
        lastViewedLessonId: progress.lastViewedLessonId ?? null,
        lastViewedModuleId: progress.lastViewedModuleId ?? null,
        lastViewedChapterId: progress.lastViewedChapterId ?? null,
        completedLessonIds: progress.completedLessonIds,
        updatedAt: progress.updatedAt,
      })
      .where(and(eq(memberCourseProgress.tenantId, tenantId), eq(memberCourseProgress.id, progress.id)))
      .returning();
    const row = rows[0];
    if (row === undefined) return null;
    const previous = new Set(current?.completedLessonIds ?? []);
    for (const lessonId of progress.completedLessonIds) {
      if (previous.has(lessonId)) continue;
      await appendMemberEvent(tx, memberEventSchema.parse({
        id: `lesson-completion:${progress.id}:${lessonId}:${progress.updatedAt}`,
        tenantId,
        memberId: row.memberId,
        type: 'lesson-completion',
        payload: { courseId: progress.courseId, lessonId },
        occurredAt: progress.updatedAt,
      }));
    }
    return progressFromRow(row);
  }, { isolationLevel: 'read committed' }),
  removeCompletedLesson: async (tenantId, input) => db.transaction(async (tx) => {
    if (input.courseIds.length === 0) return [];
    const locked = await tx
      .select()
      .from(memberCourseProgress)
      .where(and(
        eq(memberCourseProgress.tenantId, tenantId),
        eq(memberCourseProgress.memberId, input.memberId),
        inArray(memberCourseProgress.courseId, input.courseIds),
      ))
      .orderBy(asc(memberCourseProgress.courseId))
      .for('update');
    const saved = [];
    for (const row of locked) {
      if (!row.completedLessonIds.includes(input.lessonId)) {
        saved.push(row);
        continue;
      }
      const [updated] = await tx
        .update(memberCourseProgress)
        .set({
          completedLessonIds: sql`${memberCourseProgress.completedLessonIds} - ${input.lessonId}::text`,
          updatedAt: input.now,
        })
        .where(and(eq(memberCourseProgress.tenantId, tenantId), eq(memberCourseProgress.id, row.id)))
        .returning();
      if (updated !== undefined) saved.push(updated);
    }
    return saved.map(progressFromRow);
  }, { isolationLevel: 'read committed' }),
  countReferencingLesson: async (tenantId, lessonId) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(memberCourseProgress)
      .where(
        and(
          eq(memberCourseProgress.tenantId, tenantId),
          sql`(${memberCourseProgress.completedLessonIds} @> ${JSON.stringify([lessonId])}::jsonb or ${memberCourseProgress.lastViewedLessonId} = ${lessonId})`,
        ),
      );
    return rows[0]?.value ?? 0;
  },
});

export const createPostRepository = (db: Db): PostRepository => ({
  createPost: async (tenantId, post, fanoutJob, subscriberUserIds = []) => {
    const row = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(posts)
        .values({ ...post, tenantId })
        .returning();
      await createNotificationFanoutBatchRepository(tx).subscribeStaff(tenantId, {
        rootPostId: post.rootPostId, userIds: subscriberUserIds, createdAt: post.createdAt,
      });
      if (fanoutJob !== undefined) await insertFanoutJob(tx, tenantId, fanoutJob);
      return inserted[0];
    });
    if (!row) throw new Error('posts insert returned no row');
    return parsePost(row);
  },
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parsePost(row) : null;
  },
  findByIds: async (tenantId, ids) => {
    if (ids.length === 0) return [];
    const rows = await db
      .select()
      .from(posts)
      .where(and(eq(posts.tenantId, tenantId), inArray(posts.id, ids)));
    return rows.map(parsePost);
  },
  countByAuthorSince: async (tenantId, query) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(posts)
      .where(and(
        eq(posts.tenantId, tenantId),
        eq(posts.authorUserId, query.authorUserId),
        or(gte(posts.createdAt, query.since), gte(posts.editedAt, query.since)),
        isNull(posts.deletedAt),
      ));
    return rows[0]?.value ?? 0;
  },
  listRecentBodiesByAuthor: async (tenantId, query) =>
    (
      await db
        .select({ body: posts.body })
        .from(posts)
        .where(and(
          eq(posts.tenantId, tenantId),
          eq(posts.authorUserId, query.authorUserId),
          gte(posts.createdAt, query.since),
          isNull(posts.deletedAt),
        ))
        .orderBy(desc(posts.createdAt), desc(posts.id))
        .limit(query.limit)
    ).map((row) => row.body),
  listByAuthor: async (tenantId, authorUserId) =>
    (
      await db
        .select()
        .from(posts)
        .where(and(eq(posts.tenantId, tenantId), eq(posts.authorUserId, authorUserId)))
        .orderBy(asc(posts.createdAt), asc(posts.id))
    ).map(parsePost),
  listThreadsForContext: async (tenantId, query) => {
    const descending = query.order === 'desc';
    const cursor = query.cursor === undefined ? null : parseThreadCursor(query.cursor);
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.contextKind, query.contextKind),
          eq(posts.contextId, query.contextId),
          sql`${posts.parentPostId} is null`,
          ...(cursor === null
            ? []
            : [
                descending
                  ? sql`(${posts.createdAt}, ${posts.id}) < (${cursor.createdAt}, ${cursor.id})`
                  : sql`(${posts.createdAt}, ${posts.id}) > (${cursor.createdAt}, ${cursor.id})`,
              ]),
        ),
      )
      .orderBy(
        ...(descending ? [desc(posts.createdAt), desc(posts.id)] : [asc(posts.createdAt), asc(posts.id)]),
      )
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const replyCounts = await countThreadReplies(db, tenantId, page.map((post) => post.rootPostId));
    const threads = page.map((post) => ({
      post: parsePost(post),
      replyCount: replyCounts.get(post.rootPostId) ?? 0,
    }));
    const last = page.at(-1);
    return {
      threads,
      // Cursor = last item of the page, so the overflow row opens the next page.
      nextCursor: overflow && last ? threadCursor(last) : null,
    };
  },
  listThreadsForSpaces: async (tenantId, query) => {
    if (query.spaceIds.length === 0) return { threads: [], nextCursor: null };
    const cursor = query.cursor === undefined ? null : parseThreadCursor(query.cursor);
    const rows = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.contextKind, 'space'),
          inArray(posts.contextId, query.spaceIds),
          sql`${posts.parentPostId} is null`,
          ...(cursor === null
            ? []
            : [sql`(${posts.createdAt}, ${posts.id}) < (${cursor.createdAt}, ${cursor.id})`]),
        ),
      )
      .orderBy(desc(posts.createdAt), desc(posts.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const replyCounts = await countThreadReplies(db, tenantId, page.map((post) => post.rootPostId));
    const threads = page.map((post) => ({
      post: parsePost(post),
      replyCount: replyCounts.get(post.rootPostId) ?? 0,
    }));
    const last = page.at(-1);
    return { threads, nextCursor: overflow && last ? threadCursor(last) : null };
  },
  listReplies: async (tenantId, rootPostId) =>
    (
      await db
        .select()
        .from(posts)
        .where(and(eq(posts.tenantId, tenantId), eq(posts.rootPostId, rootPostId), sql`${posts.parentPostId} is not null`))
        .orderBy(asc(posts.createdAt), asc(posts.id))
    ).map(parsePost),
  listRepliesForRoots: async (tenantId, rootPostIds) => {
    if (rootPostIds.length === 0) return new Map();
    const rows = await db
      .select()
      .from(posts)
      .where(and(
        eq(posts.tenantId, tenantId),
        inArray(posts.rootPostId, rootPostIds),
        isNotNull(posts.parentPostId),
      ))
      .orderBy(asc(posts.createdAt), asc(posts.id));
    const replies = new Map<string, Post[]>();
    for (const row of rows) {
      const post = parsePost(row);
      const thread = replies.get(post.rootPostId) ?? [];
      thread.push(post);
      replies.set(post.rootPostId, thread);
    }
    return replies;
  },
  countRepliesIncludingDeleted: async (tenantId, rootPostIds) => {
    if (rootPostIds.length === 0) return new Map();
    const rows = await db
      .select({ rootPostId: posts.rootPostId, value: sql<number>`count(*)::int` })
      .from(posts)
      .where(and(
        eq(posts.tenantId, tenantId),
        inArray(posts.rootPostId, rootPostIds),
        isNotNull(posts.parentPostId),
      ))
      .groupBy(posts.rootPostId);
    return new Map(rows.map((row) => [row.rootPostId, row.value]));
  },
  updateBody: async (tenantId, input) => {
    const rows = await db
      .update(posts)
      .set({ body: input.body, bodyFormat: input.bodyFormat, editedAt: input.editedAt })
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, input.id), sql`${posts.deletedAt} is null`))
      .returning();
    const row = rows[0];
    return row ? parsePost(row) : null;
  },
  softDelete: async (tenantId, input) => {
    const rows = await db
      .update(posts)
      .set({ deletedAt: input.deletedAt, deletedBy: input.deletedBy, deletedByUserId: input.deletedByUserId, pinnedAt: null })
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, input.id), isNull(posts.deletedAt)))
      .returning();
    const row = rows[0] ?? (await db.select().from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, input.id))).limit(1))[0];
    return row ? parsePost(row) : null;
  },
  purge: async (tenantId, id, audit) => db.transaction(async (tx) => {
    await tx.execute(sql`lock table ${posts} in share row exclusive mode`);
    const [post] = await tx.select().from(posts)
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, id), isNotNull(posts.deletedAt)));
    if (post === undefined) return false;
    const removed = await tx.select({ id: posts.id }).from(posts).where(and(eq(posts.tenantId, tenantId), sql`${posts.id} in (
      with recursive descendants as (
        select id from ${posts} where tenant_id = ${tenantId} and id = ${id}
        union
        select child.id from ${posts} child join descendants parent on child.parent_post_id = parent.id
        where child.tenant_id = ${tenantId}
      ) select id from descendants
      union select id from ${posts} where tenant_id = ${tenantId} and root_post_id = ${id}
    )`));
    const ids = removed.map((row) => row.id);
    await tx.delete(postReportEvents).where(and(eq(postReportEvents.tenantId, tenantId), inArray(postReportEvents.postId, ids)));
    await tx.delete(postReports).where(and(eq(postReports.tenantId, tenantId), inArray(postReports.postId, ids)));
    await tx.delete(postReactions).where(and(eq(postReactions.tenantId, tenantId), inArray(postReactions.postId, ids)));
    await tx.delete(threadSubscriptions).where(and(eq(threadSubscriptions.tenantId, tenantId), inArray(threadSubscriptions.rootPostId, ids)));
    await tx.delete(notifications).where(and(eq(notifications.tenantId, tenantId), or(
      inArray(sql`${notifications.payload}->>'postId'`, ids),
      inArray(sql`${notifications.payload}->>'rootPostId'`, ids),
    )));
    await tx.delete(notificationFanoutJobs).where(and(eq(notificationFanoutJobs.tenantId, tenantId),
      inArray(notificationFanoutJobs.kind, ['space-post', 'thread-reply', 'lesson-question']),
      inArray(sql`${notificationFanoutJobs.payload}->>'postId'`, ids),
    ));
    await tx.update(spaceEvents).set({ discussionRootPostId: null }).where(and(
      eq(spaceEvents.tenantId, tenantId), inArray(spaceEvents.discussionRootPostId, ids),
    ));
    await tx.delete(posts).where(and(eq(posts.tenantId, tenantId), inArray(posts.id, ids)));
    await tx.insert(tenantAuditEvents).values({ ...audit, tenantId });
    return true;
  }, { isolationLevel: 'read committed' }),
  setPinned: async (tenantId, input) => {
    const rows = await db
      .update(posts)
      .set({ pinnedAt: input.pinnedAt })
      .where(and(eq(posts.tenantId, tenantId), eq(posts.id, input.id), isNull(posts.deletedAt)))
      .returning();
    const row = rows[0];
    return row ? parsePost(row) : null;
  },
  listPinnedForContext: async (tenantId, query) =>
    (
      await db
        .select()
        .from(posts)
        .where(
          and(
            eq(posts.tenantId, tenantId),
            eq(posts.contextKind, query.contextKind),
            eq(posts.contextId, query.contextId),
            isNotNull(posts.pinnedAt),
          ),
        )
        .orderBy(desc(posts.pinnedAt), desc(posts.id))
        .limit(query.limit)
    ).map(parsePost),
  countPinnedForContext: async (tenantId, query) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.contextKind, query.contextKind),
          eq(posts.contextId, query.contextId),
          isNotNull(posts.pinnedAt),
        ),
      );
    return rows[0]?.value ?? 0;
  },
  latestRootPostAt: async (tenantId, spaceIds) => {
    if (spaceIds.length === 0) return new Map();
    const rows = await db
      .select({ spaceId: posts.contextId, latestAt: sql<string>`max(${posts.createdAt})` })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.contextKind, 'space'),
          inArray(posts.contextId, spaceIds),
          isNull(posts.parentPostId),
          isNull(posts.deletedAt),
        ),
      )
      .groupBy(posts.contextId);
    return new Map(rows.map((row) => [row.spaceId, row.latestAt]));
  },
  search: async (tenantId, query) => {
    const contextFilters: SQL[] = [];
    if (query.lessonIds.length > 0) {
      const lessonFilter = and(eq(posts.contextKind, 'lesson'), inArray(posts.contextId, query.lessonIds));
      if (lessonFilter) contextFilters.push(lessonFilter);
    }
    if (query.spaceIds.length > 0) {
      const spaceFilter = and(eq(posts.contextKind, 'space'), inArray(posts.contextId, query.spaceIds));
      if (spaceFilter) contextFilters.push(spaceFilter);
    }
    if (contextFilters.length === 0) return [];
    const tsquery = buildPrefixTsquery(query.query);
    if (tsquery === null) return [];
    const rows = await db
      .select({
        post: posts,
      })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          or(...contextFilters),
          sql`${posts.deletedAt} is null`,
          sql`body_tsvector @@ to_tsquery('simple', ${tsquery})`,
        ),
      )
      .orderBy(desc(posts.createdAt))
      .limit(query.limit);
    return rows.map(
      (row): PostSearchRow => ({
        post: parsePost(row.post),
        lessonId: row.post.contextId,
      }),
    );
  },
});

export const createPostReportRepository = (db: Db): PostReportRepository => ({
  open: async (tenantId, report, event) =>
    db.transaction(async (tx) => {
      const rows = await tx
        .insert(postReports)
        .values({ ...report, tenantId })
        .onConflictDoNothing()
        .returning();
      const row = rows[0];
      if (!row) return null;
      await tx.insert(postReportEvents).values({ ...event, tenantId });
      return parsePostReport(row);
    }),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(postReports)
      .where(and(eq(postReports.tenantId, tenantId), eq(postReports.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parsePostReport(row) : null;
  },
  listByStatus: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseThreadCursor(query.cursor);
    const rows = await db
      .select()
      .from(postReports)
      .where(and(
        eq(postReports.tenantId, tenantId),
        eq(postReports.status, query.status),
        ...(cursor === null
          ? []
          : [sql`(${postReports.createdAt}, ${postReports.id}) < (${cursor.createdAt}, ${cursor.id})`]),
      ))
      .orderBy(desc(postReports.createdAt), desc(postReports.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      reports: page.map(parsePostReport),
      nextCursor: rows[query.limit] && last ? threadCursor(last) : null,
    };
  },
  countOpenByPost: async (tenantId, postIds) => {
    if (postIds.length === 0) return new Map();
    const rows = await db
      .select({ postId: postReports.postId, value: sql<number>`count(*)::int` })
      .from(postReports)
      .where(and(
        eq(postReports.tenantId, tenantId),
        eq(postReports.status, 'open'),
        inArray(postReports.postId, postIds),
      ))
      .groupBy(postReports.postId);
    return new Map(rows.map((row) => [row.postId, row.value]));
  },
  countOpen: async (tenantId) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(postReports)
      .where(and(eq(postReports.tenantId, tenantId), eq(postReports.status, 'open')));
    return rows[0]?.value ?? 0;
  },
  resolve: async (tenantId, input, event) =>
    db.transaction(async (tx) => {
      const rows = await tx
        .update(postReports)
        .set({
          status: input.status,
          resolvedAt: input.resolvedAt,
          resolvedByUserId: input.resolvedByUserId,
        })
        .where(and(
          eq(postReports.tenantId, tenantId),
          eq(postReports.id, input.id),
          eq(postReports.status, 'open'),
        ))
        .returning();
      const row = rows[0];
      if (!row) return null;
      await tx.insert(postReportEvents).values({ ...event, tenantId });
      return parsePostReport(row);
    }),
  resolveAllForPost: async (tenantId, input, event) =>
    db.transaction(async (tx) => {
      const resolved = await tx
        .update(postReports)
        .set({
          status: 'resolved',
          resolvedAt: input.resolvedAt,
          resolvedByUserId: input.resolvedByUserId,
        })
        .where(and(
          eq(postReports.tenantId, tenantId),
          eq(postReports.postId, input.postId),
          eq(postReports.status, 'open'),
        ))
        .returning({ id: postReports.id });
      if (resolved.length === 0) return 0;
      await tx.insert(postReportEvents).values(resolved.map(({ id }) => ({ ...event(id), tenantId })));
      return resolved.length;
    }),
});

export const createThreadSubscriptionRepository = (db: Db): ThreadSubscriptionRepository => ({
  upsert: async (tenantId, input) => {
    const rows = await db
      .insert(threadSubscriptions)
      .values({ tenantId, userId: input.userId, rootPostId: input.rootPostId, createdAt: input.createdAt, mutedAt: null })
      .onConflictDoUpdate({
        target: [
          threadSubscriptions.tenantId,
          threadSubscriptions.userId,
          threadSubscriptions.rootPostId,
        ],
        set: { mutedAt: null },
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('thread_subscriptions upsert returned no row');
    return row;
  },
  mute: async (tenantId, input) => {
    const rows = await db
      .update(threadSubscriptions)
      .set({ mutedAt: input.mutedAt })
      .where(
        and(
          eq(threadSubscriptions.tenantId, tenantId),
          eq(threadSubscriptions.userId, input.userId),
          eq(threadSubscriptions.rootPostId, input.rootPostId),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },
  listSubscribersPage: async (tenantId, query) =>
    db
      .select()
      .from(threadSubscriptions)
      .where(
        and(
          eq(threadSubscriptions.tenantId, tenantId),
          eq(threadSubscriptions.rootPostId, query.rootPostId),
          ...(query.afterUserId === null ? [] : [gt(threadSubscriptions.userId, query.afterUserId)]),
        ),
      )
      .orderBy(asc(threadSubscriptions.userId))
      .limit(query.limit),
  listForUser: async (tenantId, input) =>
    input.rootPostIds.length === 0
      ? []
      : db
          .select()
          .from(threadSubscriptions)
          .where(
            and(
              eq(threadSubscriptions.tenantId, tenantId),
              eq(threadSubscriptions.userId, input.userId),
              inArray(threadSubscriptions.rootPostId, input.rootPostIds),
            ),
          ),
});

export const createSpaceRepository = (db: Db): SpaceRepository => ({
  list: async (tenantId, options) =>
    (
      await db
        .select()
        .from(spaces)
        .where(
          options?.includeArchived
            ? eq(spaces.tenantId, tenantId)
            : and(eq(spaces.tenantId, tenantId), isNull(spaces.archivedAt)),
        )
        .orderBy(asc(spaces.position), asc(spaces.createdAt), asc(spaces.id))
    ).map(parseSpace),
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(spaces)
      .where(and(eq(spaces.tenantId, tenantId), eq(spaces.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseSpace(row) : null;
  },
  findBySlug: async (tenantId, slug) => {
    const rows = await db
      .select()
      .from(spaces)
      .where(and(eq(spaces.tenantId, tenantId), eq(spaces.slug, slug)))
      .limit(1);
    const row = rows[0];
    return row ? parseSpace(row) : null;
  },
  create: async (tenantId, space) => {
    await db.insert(spaces).values({ ...space, tenantId });
  },
  update: async (tenantId, space) => {
    const rows = await db
      .update(spaces)
      .set({
        name: space.name,
        description: space.description,
        visibility: space.visibility,
        productIds: space.productIds,
        publicReadOnly: space.publicReadOnly,
        position: space.position,
      })
      .where(and(eq(spaces.tenantId, tenantId), eq(spaces.id, space.id)))
      .returning();
    const row = rows[0];
    return row ? parseSpace(row) : null;
  },
  setArchived: async (tenantId, input) => {
    const rows = await db
      .update(spaces)
      .set({ archivedAt: input.archivedAt })
      .where(and(eq(spaces.tenantId, tenantId), eq(spaces.id, input.id)))
      .returning();
    const row = rows[0];
    return row ? parseSpace(row) : null;
  },
  delete: async (tenantId, id) => {
    const rows = await db
      .delete(spaces)
      .where(and(eq(spaces.tenantId, tenantId), eq(spaces.id, id)))
      .returning({ id: spaces.id });
    return rows.length > 0;
  },
  stats: async (tenantId, spaceIds) => {
    const result = new Map<string, { posts: number; followers: number }>();
    if (spaceIds.length === 0) return result;
    for (const id of spaceIds) result.set(id, { posts: 0, followers: 0 });
    const postRows = await db
      .select({ spaceId: posts.contextId, count: sql<number>`count(*)::int` })
      .from(posts)
      .where(
        and(
          eq(posts.tenantId, tenantId),
          eq(posts.contextKind, 'space'),
          inArray(posts.contextId, spaceIds),
          isNull(posts.deletedAt),
        ),
      )
      .groupBy(posts.contextId);
    for (const row of postRows) {
      result.set(row.spaceId, { ...(result.get(row.spaceId) ?? { posts: 0, followers: 0 }), posts: row.count });
    }
    const followerRows = await db
      .select({ spaceId: spaceSubscriptions.spaceId, count: sql<number>`count(*)::int` })
      .from(spaceSubscriptions)
      .where(and(eq(spaceSubscriptions.tenantId, tenantId), inArray(spaceSubscriptions.spaceId, spaceIds)))
      .groupBy(spaceSubscriptions.spaceId);
    for (const row of followerRows) {
      result.set(row.spaceId, {
        ...(result.get(row.spaceId) ?? { posts: 0, followers: 0 }),
        followers: row.count,
      });
    }
    return result;
  },
});

const parseSpaceEvent = (row: typeof spaceEvents.$inferSelect): SpaceEvent =>
  spaceEventSchema.parse(row);

const eventCursor = (row: { id: string; startsAt: string }): string =>
  `${row.startsAt}|${row.id}`;

const parseEventCursor = (cursor: string): { startsAt: string; id: string } => {
  const separator = cursor.indexOf('|');
  return { startsAt: cursor.slice(0, separator), id: cursor.slice(separator + 1) };
};

export const createSpaceEventRepository = (db: Db): SpaceEventRepository => ({
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(spaceEvents)
      .where(and(eq(spaceEvents.tenantId, tenantId), eq(spaceEvents.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseSpaceEvent(row) : null;
  },
  insert: async (tenantId, event, fanoutJob) => {
    const row = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(spaceEvents)
        .values({ ...event, tenantId })
        .returning();
      if (fanoutJob !== undefined) await insertFanoutJob(tx, tenantId, fanoutJob);
      return inserted[0];
    });
    if (!row) throw new Error('space_events insert returned no row');
    return parseSpaceEvent(row);
  },
  update: async (tenantId, eventId, change, updatedAt) => db.transaction(async (tx) => {
    const ownEvent = and(eq(spaceEvents.tenantId, tenantId), eq(spaceEvents.id, eventId));
    const [locked] = await tx.select().from(spaceEvents).where(ownEvent).for('no key update');
    const changed = applySpaceEventChange(locked === undefined ? null : parseSpaceEvent(locked), change, updatedAt);
    if (!changed.ok) return changed;
    const event = changed.value;
    await tx
      .update(spaceEvents)
      .set({
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        location: event.location,
        url: event.url,
        liveEmbedUrl: event.liveEmbedUrl,
        replayUrl: event.replayUrl,
        updatedAt: event.updatedAt,
      })
      .where(ownEvent);
    return changed;
  }, { isolationLevel: 'read committed' }),
  softDelete: async (tenantId, input) => {
    const rows = await db
      .update(spaceEvents)
      .set({ deletedAt: input.deletedAt })
      .where(and(eq(spaceEvents.tenantId, tenantId), eq(spaceEvents.id, input.id), isNull(spaceEvents.deletedAt)))
      .returning();
    const row = rows[0];
    return row ? parseSpaceEvent(row) : null;
  },
  listForSpace: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseEventCursor(query.cursor);
    const upcoming = query.scope === 'upcoming';
    const rows = await db
      .select()
      .from(spaceEvents)
      .where(
        and(
          eq(spaceEvents.tenantId, tenantId),
          eq(spaceEvents.spaceId, query.spaceId),
          isNull(spaceEvents.deletedAt),
          upcoming
            ? gte(spaceEvents.endsAt, query.now)
            : sql`${spaceEvents.endsAt} < ${query.now}`,
          ...(cursor === null
            ? []
            : [
                upcoming
                  ? sql`(${spaceEvents.startsAt}, ${spaceEvents.id}) > (${cursor.startsAt}, ${cursor.id})`
                  : sql`(${spaceEvents.startsAt}, ${spaceEvents.id}) < (${cursor.startsAt}, ${cursor.id})`,
              ]),
        ),
      )
      .orderBy(
        upcoming ? asc(spaceEvents.startsAt) : desc(spaceEvents.startsAt),
        upcoming ? asc(spaceEvents.id) : desc(spaceEvents.id),
      )
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const last = page.at(-1);
    return {
      events: page.map(parseSpaceEvent),
      nextCursor: overflow && last ? eventCursor(last) : null,
    };
  },
  listUpcomingForSpaces: async (tenantId, query) => {
    if (query.spaceIds.length === 0) return [];
    const rows = await db
      .select()
      .from(spaceEvents)
      .where(
        and(
          eq(spaceEvents.tenantId, tenantId),
          inArray(spaceEvents.spaceId, query.spaceIds),
          isNull(spaceEvents.deletedAt),
          gte(spaceEvents.endsAt, query.now),
        ),
      )
      .orderBy(asc(spaceEvents.startsAt), asc(spaceEvents.id))
      .limit(query.limit);
    return rows.map(parseSpaceEvent);
  },
});

export const createSpaceEventRsvpRepository = (db: Db): SpaceEventRsvpRepository => ({
  upsert: async (tenantId, input) => {
    const rows = await db
      .insert(spaceEventRsvps)
      .values({
        tenantId,
        eventId: input.eventId,
        userId: input.userId,
        status: input.status,
        updatedAt: input.updatedAt,
      })
      .onConflictDoUpdate({
        target: [spaceEventRsvps.tenantId, spaceEventRsvps.eventId, spaceEventRsvps.userId],
        set: { status: input.status, updatedAt: input.updatedAt },
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('space_event_rsvps upsert returned no row');
    return spaceEventRsvpSchema.parse(row);
  },
  countsForEvents: async (tenantId, eventIds) => {
    const counts = new Map<string, { going: number; notGoing: number }>();
    if (eventIds.length === 0) return counts;
    for (const eventId of eventIds) counts.set(eventId, { going: 0, notGoing: 0 });
    const rows = await db
      .select({
        eventId: spaceEventRsvps.eventId,
        status: spaceEventRsvps.status,
        count: sql<number>`count(*)::int`,
      })
      .from(spaceEventRsvps)
      .where(and(eq(spaceEventRsvps.tenantId, tenantId), inArray(spaceEventRsvps.eventId, eventIds)))
      .groupBy(spaceEventRsvps.eventId, spaceEventRsvps.status);
    for (const row of rows) {
      const current = counts.get(row.eventId) ?? { going: 0, notGoing: 0 };
      counts.set(
        row.eventId,
        row.status === 'going'
          ? { ...current, going: row.count }
          : { ...current, notGoing: row.count },
      );
    }
    return counts;
  },
  listForViewer: async (tenantId, input) =>
    input.eventIds.length === 0
      ? []
      : (
          await db
            .select()
            .from(spaceEventRsvps)
            .where(
              and(
                eq(spaceEventRsvps.tenantId, tenantId),
                eq(spaceEventRsvps.userId, input.userId),
                inArray(spaceEventRsvps.eventId, input.eventIds),
              ),
            )
        ).map((row): SpaceEventRsvp => spaceEventRsvpSchema.parse(row)),
});

export const createPostReactionRepository = (db: Db): PostReactionRepository => ({
  add: async (tenantId, input) => {
    const rows = await db
      .insert(postReactions)
      .values({
        tenantId,
        postId: input.postId,
        userId: input.userId,
        emoji: input.emoji,
        createdAt: input.createdAt,
      })
      .onConflictDoNothing({
        target: [postReactions.postId, postReactions.userId, postReactions.emoji],
      })
      .returning({ postId: postReactions.postId });
    return rows.length > 0;
  },
  remove: async (tenantId, input) => {
    const rows = await db
      .delete(postReactions)
      .where(
        and(
          eq(postReactions.tenantId, tenantId),
          eq(postReactions.postId, input.postId),
          eq(postReactions.userId, input.userId),
          eq(postReactions.emoji, input.emoji),
        ),
      )
      .returning({ postId: postReactions.postId });
    return rows.length > 0;
  },
  summarize: async (tenantId, input) => {
    if (input.postIds.length === 0) return new Map();
    const rows = await db
      .select({
        postId: postReactions.postId,
        emoji: postReactions.emoji,
        count: sql<number>`count(*)::int`,
        viewerReacted: sql<boolean>`bool_or(${postReactions.userId} = ${input.viewerUserId})`,
      })
      .from(postReactions)
      .where(and(eq(postReactions.tenantId, tenantId), inArray(postReactions.postId, input.postIds)))
      .groupBy(postReactions.postId, postReactions.emoji);
    const byPost = new Map<string, ReactionSummary[]>();
    for (const row of rows) {
      const summary = reactionSummarySchema.parse({
        emoji: row.emoji,
        count: row.count,
        viewerReacted: row.viewerReacted,
      });
      byPost.set(row.postId, [...(byPost.get(row.postId) ?? []), summary]);
    }
    const order = new Map(REACTION_EMOJIS.map((emoji, index) => [emoji, index] as const));
    for (const summaries of byPost.values()) {
      summaries.sort((a, b) => (order.get(a.emoji) ?? 0) - (order.get(b.emoji) ?? 0));
    }
    return byPost;
  },
});

export const createSpaceSubscriptionRepository = (db: Db): SpaceSubscriptionRepository => ({
  follow: async (tenantId, input) => {
    await db
      .insert(spaceSubscriptions)
      .values({ tenantId, userId: input.userId, spaceId: input.spaceId, createdAt: input.createdAt })
      .onConflictDoNothing({
        target: [spaceSubscriptions.tenantId, spaceSubscriptions.userId, spaceSubscriptions.spaceId],
      });
  },
  unfollow: async (tenantId, input) => {
    const rows = await db
      .delete(spaceSubscriptions)
      .where(
        and(
          eq(spaceSubscriptions.tenantId, tenantId),
          eq(spaceSubscriptions.userId, input.userId),
          eq(spaceSubscriptions.spaceId, input.spaceId),
        ),
      )
      .returning({ spaceId: spaceSubscriptions.spaceId });
    return rows.length > 0;
  },
  listFollowersPage: async (tenantId, query) =>
    db
      .select()
      .from(spaceSubscriptions)
      .where(
        and(
          eq(spaceSubscriptions.tenantId, tenantId),
          eq(spaceSubscriptions.spaceId, query.spaceId),
          ...(query.afterUserId === null ? [] : [gt(spaceSubscriptions.userId, query.afterUserId)]),
        ),
      )
      .orderBy(asc(spaceSubscriptions.userId))
      .limit(query.limit),
  listForUser: async (tenantId, input) =>
    input.spaceIds.length === 0
      ? []
      : db
          .select()
          .from(spaceSubscriptions)
          .where(
            and(
              eq(spaceSubscriptions.tenantId, tenantId),
              eq(spaceSubscriptions.userId, input.userId),
              inArray(spaceSubscriptions.spaceId, input.spaceIds),
            ),
          ),
});

export const createSpaceSeenRepository = (db: Db): SpaceSeenRepository => ({
  markSeen: async (tenantId, input) => {
    await db
      .insert(spaceSeenMarks)
      .values({ tenantId, userId: input.userId, spaceId: input.spaceId, seenAt: input.seenAt })
      .onConflictDoUpdate({
        target: [spaceSeenMarks.tenantId, spaceSeenMarks.userId, spaceSeenMarks.spaceId],
        set: { seenAt: input.seenAt },
      });
  },
  listForUser: async (tenantId, input) =>
    input.spaceIds.length === 0
      ? []
      : db
          .select({ spaceId: spaceSeenMarks.spaceId, seenAt: spaceSeenMarks.seenAt })
          .from(spaceSeenMarks)
          .where(
            and(
              eq(spaceSeenMarks.tenantId, tenantId),
              eq(spaceSeenMarks.userId, input.userId),
              inArray(spaceSeenMarks.spaceId, input.spaceIds),
            ),
          ),
});

const parseDmConversation = (row: typeof dmConversations.$inferSelect): DmConversation =>
  dmConversationSchema.parse(row);

const parseDmMessage = (row: typeof dmMessages.$inferSelect): DmMessage =>
  dmMessageSchema.parse(row);

const dmCursor = (row: { id: string }, at: string): string => `${at}|${row.id}`;

const parseDmCursor = (cursor: string): { at: string; id: string } => {
  const separator = cursor.indexOf('|');
  return { at: cursor.slice(0, separator), id: cursor.slice(separator + 1) };
};

export const createDmConversationRepository = (db: Db): DmConversationRepository => ({
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(dmConversations)
      .where(and(eq(dmConversations.tenantId, tenantId), eq(dmConversations.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseDmConversation(row) : null;
  },
  findByParticipants: async (tenantId, pair) => {
    const rows = await db
      .select()
      .from(dmConversations)
      .where(
        and(
          eq(dmConversations.tenantId, tenantId),
          eq(dmConversations.participantLowUserId, pair.low),
          eq(dmConversations.participantHighUserId, pair.high),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? parseDmConversation(row) : null;
  },
  insert: async (tenantId, conversation) => {
    const rows = await db
      .insert(dmConversations)
      .values({ ...conversation, tenantId })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('dm_conversations insert returned no row');
    return parseDmConversation(row);
  },
  listForParticipant: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseDmCursor(query.cursor);
    const rows = await db
      .select()
      .from(dmConversations)
      .where(
        and(
          eq(dmConversations.tenantId, tenantId),
          or(
            eq(dmConversations.participantLowUserId, query.userId),
            eq(dmConversations.participantHighUserId, query.userId),
          ),
          ...(cursor === null
            ? []
            : [sql`(${dmConversations.lastMessageAt}, ${dmConversations.id}) < (${cursor.at}, ${cursor.id})`]),
        ),
      )
      .orderBy(desc(dmConversations.lastMessageAt), desc(dmConversations.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const last = page.at(-1);
    return {
      conversations: page.map(parseDmConversation),
      nextCursor: overflow && last ? dmCursor(last, last.lastMessageAt) : null,
    };
  },
  countCreatedBySince: async (tenantId, query) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(dmConversations)
      .where(
        and(
          eq(dmConversations.tenantId, tenantId),
          eq(dmConversations.createdByUserId, query.createdByUserId),
          gte(dmConversations.createdAt, query.since),
        ),
      );
    return rows[0]?.value ?? 0;
  },
  countUnreadForParticipant: async (tenantId, userId) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(dmConversations)
      .leftJoin(
        dmConversationStates,
        and(
          eq(dmConversationStates.tenantId, dmConversations.tenantId),
          eq(dmConversationStates.conversationId, dmConversations.id),
          eq(dmConversationStates.userId, userId),
        ),
      )
      .where(
        and(
          eq(dmConversations.tenantId, tenantId),
          or(
            eq(dmConversations.participantLowUserId, userId),
            eq(dmConversations.participantHighUserId, userId),
          ),
          isNotNull(dmConversations.lastMessageId),
          ne(dmConversations.lastMessageSenderUserId, userId),
          or(
            isNull(dmConversationStates.lastReadAt),
            sql`${dmConversations.lastMessageAt} > ${dmConversationStates.lastReadAt}`,
          ),
        ),
      );
    return rows[0]?.value ?? 0;
  },
  applyLastMessage: async (tenantId, input) => {
    const rows = await db
      .update(dmConversations)
      .set({
        lastMessageId: input.lastMessageId,
        lastMessageAt: input.lastMessageAt,
        lastMessageSnippet: input.lastMessageSnippet,
        lastMessageSenderUserId: input.lastMessageSenderUserId,
      })
      .where(
        and(eq(dmConversations.tenantId, tenantId), eq(dmConversations.id, input.conversationId)),
      )
      .returning();
    const row = rows[0];
    return row ? parseDmConversation(row) : null;
  },
});

export const createDmMessageRepository = (db: Db): DmMessageRepository => ({
  insert: async (tenantId, message) => {
    const rows = await db
      .insert(dmMessages)
      .values({ ...message, tenantId })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('dm_messages insert returned no row');
    return parseDmMessage(row);
  },
  listForConversation: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseDmCursor(query.cursor);
    const rows = await db
      .select()
      .from(dmMessages)
      .where(
        and(
          eq(dmMessages.tenantId, tenantId),
          eq(dmMessages.conversationId, query.conversationId),
          ...(cursor === null
            ? []
            : [sql`(${dmMessages.createdAt}, ${dmMessages.id}) < (${cursor.at}, ${cursor.id})`]),
        ),
      )
      .orderBy(desc(dmMessages.createdAt), desc(dmMessages.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const last = page.at(-1);
    return {
      messages: page.map(parseDmMessage),
      nextCursor: overflow && last ? dmCursor(last, last.createdAt) : null,
    };
  },
  countRecentBySender: async (tenantId, senderUserId, sinceIso) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(dmMessages)
      .where(
        and(
          eq(dmMessages.tenantId, tenantId),
          eq(dmMessages.senderUserId, senderUserId),
          gte(dmMessages.createdAt, sinceIso),
        ),
      );
    return rows[0]?.value ?? 0;
  },
});

export const createDmConversationStateRepository = (db: Db): DmConversationStateRepository => ({
  findForViewer: async (tenantId, input) =>
    input.conversationIds.length === 0
      ? []
      : (
          await db
            .select()
            .from(dmConversationStates)
            .where(
              and(
                eq(dmConversationStates.tenantId, tenantId),
                eq(dmConversationStates.userId, input.userId),
                inArray(dmConversationStates.conversationId, input.conversationIds),
              ),
            )
        ).map((row): DmConversationState => dmConversationStateSchema.parse(row)),
  markRead: async (tenantId, input) => {
    const rows = await db
      .insert(dmConversationStates)
      .values({
        tenantId,
        conversationId: input.conversationId,
        userId: input.userId,
        lastReadAt: input.lastReadAt,
      })
      .onConflictDoUpdate({
        target: [
          dmConversationStates.tenantId,
          dmConversationStates.conversationId,
          dmConversationStates.userId,
        ],
        set: { lastReadAt: input.lastReadAt },
      })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('dm_conversation_states upsert returned no row');
    return dmConversationStateSchema.parse(row);
  },
});

export const createMemberBlockRepository = (db: Db): MemberBlockRepository => ({
  block: async (tenantId, block) => {
    const rows = await db
      .insert(memberBlocks)
      .values({ ...block, tenantId })
      .onConflictDoNothing()
      .returning();
    return rows.length > 0;
  },
  unblock: async (tenantId, input) => {
    const rows = await db
      .delete(memberBlocks)
      .where(
        and(
          eq(memberBlocks.tenantId, tenantId),
          eq(memberBlocks.blockerUserId, input.blockerUserId),
          eq(memberBlocks.blockedUserId, input.blockedUserId),
        ),
      )
      .returning();
    return rows.length > 0;
  },
  findDirections: async (tenantId, query) => {
    const directions = new Map<string, DmBlockDirections>(
      query.otherUserIds.map((userId) => [userId, { blockedByViewer: false, blocksViewer: false }]),
    );
    if (query.otherUserIds.length === 0) return directions;
    const rows = await db
      .select()
      .from(memberBlocks)
      .where(
        and(
          eq(memberBlocks.tenantId, tenantId),
          or(
            and(
              eq(memberBlocks.blockerUserId, query.viewerUserId),
              inArray(memberBlocks.blockedUserId, query.otherUserIds),
            ),
            and(
              eq(memberBlocks.blockedUserId, query.viewerUserId),
              inArray(memberBlocks.blockerUserId, query.otherUserIds),
            ),
          ),
        ),
      );
    for (const row of rows) {
      const viewerIsBlocker = row.blockerUserId === query.viewerUserId;
      const otherUserId = viewerIsBlocker ? row.blockedUserId : row.blockerUserId;
      const current = directions.get(otherUserId);
      if (current === undefined) continue;
      directions.set(otherUserId, {
        blockedByViewer: current.blockedByViewer || viewerIsBlocker,
        blocksViewer: current.blocksViewer || !viewerIsBlocker,
      });
    }
    return directions;
  },
});

const parseDmReport = (report: typeof dmReports.$inferSelect): DmReport =>
  dmReportSchema.parse(report);

export const createDmReportRepository = (db: Db): DmReportRepository => ({
  open: async (tenantId, report) => {
    const rows = await db
      .insert(dmReports)
      .values({ ...report, tenantId })
      .onConflictDoNothing()
      .returning();
    const row = rows[0];
    return row ? parseDmReport(row) : null;
  },
  listByStatus: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseThreadCursor(query.cursor);
    const rows = await db
      .select()
      .from(dmReports)
      .where(and(
        eq(dmReports.tenantId, tenantId),
        eq(dmReports.status, query.status),
        ...(cursor === null
          ? []
          : [sql`(${dmReports.createdAt}, ${dmReports.id}) < (${cursor.createdAt}, ${cursor.id})`]),
      ))
      .orderBy(desc(dmReports.createdAt), desc(dmReports.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      reports: page.map(parseDmReport),
      nextCursor: rows[query.limit] && last ? threadCursor(last) : null,
    };
  },
  countOpen: async (tenantId) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(dmReports)
      .where(and(eq(dmReports.tenantId, tenantId), eq(dmReports.status, 'open')));
    return rows[0]?.value ?? 0;
  },
  resolve: async (tenantId, input) => {
    const rows = await db
      .update(dmReports)
      .set({
        status: 'resolved',
        resolvedAt: input.resolvedAt,
        resolvedByUserId: input.resolvedByUserId,
      })
      .where(and(
        eq(dmReports.tenantId, tenantId),
        eq(dmReports.id, input.id),
        eq(dmReports.status, 'open'),
      ))
      .returning();
    const row = rows[0];
    return row ? parseDmReport(row) : null;
  },
});

const unreadDmConversationFilter = (
  tenantId: string,
  recipientUserId: string,
  conversationId: string,
): SQL[] => [
  eq(notifications.tenantId, tenantId),
  eq(notifications.recipientUserId, recipientUserId),
  eq(notifications.kind, 'dm-message'),
  sql`${notifications.readAt} is null`,
  sql`${notifications.payload}->>'contextId' = ${conversationId}`,
];

/** Keyed on the context rather than the kind, so a future DM-flavoured kind is excluded too. */
const notDirectMessage = (): SQL =>
  sql`${notifications.payload}->>'contextKind' is distinct from 'dm'`;

export const createNotificationRepository = (db: Db): NotificationRepository => ({
  insert: async (tenantId, notification) => {
    const rows = await db
      .insert(notifications)
      .values({ ...notification, tenantId })
      .returning();
    const row = rows[0];
    if (!row) throw new Error('notifications insert returned no row');
    return parseNotification(row);
  },
  insertMany: async (tenantId, batch) => {
    if (batch.length === 0) return [];
    const rows = await db
      .insert(notifications)
      .values(batch.map((notification) => ({ ...notification, tenantId })))
      .onConflictDoNothing({
        target: [notifications.tenantId, notifications.recipientUserId, notifications.sourceKey],
        where: sql`${notifications.sourceKey} is not null`,
      })
      .returning();
    return rows.map(parseNotification);
  },
  listForRecipient: async (tenantId, query) => {
    const cursor = query.cursor === undefined ? null : parseNotificationCursor(query.cursor);
    const rows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.recipientUserId, query.recipientUserId),
          ...(query.excludeDms === true ? [notDirectMessage()] : []),
          ...(query.unreadOnly === true ? [sql`${notifications.readAt} is null`] : []),
          ...(cursor === null
            ? []
            : [sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor.createdAt}, ${cursor.id})`]),
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const overflow = rows[query.limit];
    const last = page.at(-1);
    return {
      notifications: page.map(parseNotification),
      nextCursor: overflow && last ? notificationCursor(last) : null,
    };
  },
  markRead: async (tenantId, input) => {
    const rows = await db
      .update(notifications)
      .set({ readAt: input.readAt })
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.id, input.id),
          eq(notifications.recipientUserId, input.recipientUserId),
        ),
      )
      .returning();
    const row = rows[0];
    return row ? parseNotification(row) : null;
  },
  markAllRead: async (tenantId, input) => {
    const rows = await db
      .update(notifications)
      .set({ readAt: input.readAt })
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.recipientUserId, input.recipientUserId),
          sql`${notifications.readAt} is null`,
        ),
      )
      .returning({ id: notifications.id });
    return rows.length;
  },
  unreadCount: async (tenantId, recipientUserId, options) => {
    const rows = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.recipientUserId, recipientUserId),
          ...(options?.excludeDms === true ? [notDirectMessage()] : []),
          sql`${notifications.readAt} is null`,
        ),
      );
    return rows[0]?.value ?? 0;
  },
  hasUnreadDmNotification: async (tenantId, recipientUserId, conversationId) => {
    const rows = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(...unreadDmConversationFilter(tenantId, recipientUserId, conversationId)))
      .limit(1);
    return rows.length > 0;
  },
  markDmConversationRead: async (tenantId, input) => {
    const rows = await db
      .update(notifications)
      .set({ readAt: input.readAt })
      .where(
        and(...unreadDmConversationFilter(tenantId, input.recipientUserId, input.conversationId)),
      )
      .returning({ id: notifications.id });
    return rows.length;
  },
});

export const createMemberRepository = (db: Db): MemberRepository => ({
  findById: async (tenantId, memberId) => {
    const rows = await db
      .select()
      .from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.id, memberId)))
      .limit(1);
    return rows[0] ?? null;
  },
  findByEmail: async (tenantId, email) => {
    const rows = await db
      .select()
      .from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.email, email)))
      .limit(1);
    return rows[0] ?? null;
  },
  listWithProductIds: async (tenantId, now) =>
    db
      .select({
        id: members.id,
        email: members.email,
        displayName: members.displayName,
        tags: members.tags,
        marketingConsents: members.marketingConsents,
        externalCustomerIds: members.externalCustomerIds,
        createdAt: members.createdAt,
        deletedAt: members.deletedAt,
        bannedAt: members.bannedAt,
        bannedReason: members.bannedReason,
        productIds: sql<
          string[]
        >`coalesce(array_agg(${productGrants.productId}) filter (where ${productGrants.productId} is not null), '{}')`,
        activeProductIds: sql<
          string[]
        >`coalesce(array_agg(${productGrants.productId}) filter (where ${productGrants.productId} is not null and ${productGrants.startsAt}::timestamptz <= ${now}::timestamptz and (${productGrants.expiresAt} is null or ${productGrants.expiresAt}::timestamptz >= ${now}::timestamptz)), '{}')`,
      })
      .from(members)
      .leftJoin(
        productGrants,
        and(eq(productGrants.tenantId, members.tenantId), eq(productGrants.memberId, members.id), eq(productGrants.mode, 'live')),
      )
      .where(eq(members.tenantId, tenantId))
      .groupBy(
        members.id,
        members.email,
        members.displayName,
        members.tags,
        members.marketingConsents,
        members.externalCustomerIds,
        members.createdAt,
        members.deletedAt,
        members.bannedAt,
        members.bannedReason,
      )
      .orderBy(asc(members.createdAt)),
  create: async (tenantId, member) => {
    await db
      .insert(members)
      .values({
        id: member.id,
        tenantId,
        userId: member.userId,
        email: member.email,
        displayName: member.displayName,
        language: member.language ?? null,
        tags: member.tags,
        marketingConsents: member.marketingConsents,
        externalCustomerIds: member.externalCustomerIds,
        createdAt: member.createdAt,
        deletedAt: member.deletedAt,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
      })
      .onConflictDoNothing({ target: [members.tenantId, members.userId] });
  },
  updateEmail: async (tenantId, memberId, email) => {
    const rows = await db
      .update(members)
      .set({ email })
      .where(and(eq(members.tenantId, tenantId), eq(members.id, memberId)))
      .returning();
    return rows[0] ?? null;
  },
  updateDisplayName: async (tenantId, memberId, displayName) => {
    const rows = await db
      .update(members)
      .set({ displayName })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.id, memberId),
        isNull(members.deletedAt),
      ))
      .returning();
    return rows[0] ?? null;
  },
  updateLanguage: async (tenantId, memberId, language) => {
    const rows = await db
      .update(members)
      .set({ language })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.id, memberId),
        isNull(members.deletedAt),
      ))
      .returning();
    return rows[0] ?? null;
  },
  updateVideoAutoplay: async (tenantId, memberId, videoAutoplay) => {
    const rows = await db
      .update(members)
      .set({ videoAutoplay })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.id, memberId),
        isNull(members.deletedAt),
      ))
      .returning();
    return rows[0] ?? null;
  },
  updateDmOptOut: async (tenantId, memberId, dmOptOutAt) => {
    const rows = await db
      .update(members)
      .set({ dmOptOutAt })
      .where(and(
        eq(members.tenantId, tenantId),
        eq(members.id, memberId),
        isNull(members.deletedAt),
      ))
      .returning();
    return rows[0] ?? null;
  },
  setBanned: async (tenantId, input, event) =>
    db.transaction(async (tx) => {
      const rows = await tx
        .update(members)
        .set({
          bannedAt: input.bannedAt,
          bannedReason: input.reason,
          bannedByUserId: input.bannedAt === null ? null : input.actorUserId,
        })
        .where(and(
          eq(members.tenantId, tenantId),
          eq(members.id, input.memberId),
          isNull(members.deletedAt),
        ))
        .returning();
      const row = rows[0];
      if (!row) return null;
      await appendMemberEvent(tx, memberEventSchema.parse({ ...event, tenantId }));
      return row;
    }),
});

const erasedDmSnapshot = (display: string, senderIsReporter: boolean): SQL =>
  sql`(
    select coalesce(
      jsonb_agg(
        case
          when (entry->>'senderIsReporter')::boolean = ${senderIsReporter}::boolean
            then jsonb_set(entry, '{senderDisplay}', to_jsonb(${display}::text))
          else entry
        end
        order by idx
      ),
      '[]'::jsonb
    )
    from jsonb_array_elements(${dmReports.snapshot}) with ordinality as tail(entry, idx)
  )`;

export const createMemberErasureRepository = (db: Db, emailHmac: EmailHmac): MemberErasurePort => ({
  pseudonymize: async (tenantId, input) =>
    db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const rows = await tx
        .select()
        .from(members)
        .where(and(eq(members.tenantId, tenantId), eq(members.id, input.memberId)))
        .limit(1).for('update');
      const member = rows[0];
      if (!member) return null;
      if (member.deletedAt !== null) {
        return {
          alreadyDeleted: true,
          authUserErased: false,
          deletedTeamInvitations: 0,
          erasureRequestId: null,
          avatarUrl: null,
          closedSubscriptions: [],
        };
      }
      await tx.select({ id: user.id }).from(user).where(eq(user.id, member.userId)).for('update');
      const deletedInvitations = await tx.delete(tenantAdminInvitations).where(and(
        eq(tenantAdminInvitations.tenantId, tenantId),
        eq(tenantAdminInvitations.userId, member.userId),
      )).returning({ id: tenantAdminInvitations.id });
      await tx.delete(accountEmailChangeRequests).where(and(
        eq(accountEmailChangeRequests.tenantId, tenantId),
        eq(accountEmailChangeRequests.userId, member.userId),
      ));
      await tx.delete(surveyResponses).where(and(eq(surveyResponses.tenantId, tenantId), eq(surveyResponses.memberId, input.memberId)));
      await tx.delete(downloadCopies).where(and(eq(downloadCopies.tenantId, tenantId), eq(downloadCopies.memberId, input.memberId)));
      const [openErasureRequest] = await tx
        .select({ id: memberErasureRequests.id })
        .from(memberErasureRequests)
        .where(
          and(
            eq(memberErasureRequests.tenantId, tenantId),
            eq(memberErasureRequests.memberId, input.memberId),
            eq(memberErasureRequests.status, 'open'),
          ),
        )
        .limit(1);

      await tx.update(checkoutSnapshots).set({ attribution: null }).where(and(
        eq(checkoutSnapshots.tenantId, tenantId),
        exists(tx.select({ id: orders.id }).from(orders).where(and(
          eq(orders.tenantId, tenantId),
          eq(orders.memberId, input.memberId),
          eq(checkoutSnapshots.providerSessionId, sql`${orders.providerObjectIds}->>'checkoutSession'`),
        ))),
      ));
      await tx.update(orders).set({
        attribution: null,
        metaCapiConsentWithdrawnAt: sql`coalesce(${orders.metaCapiConsentWithdrawnAt}, ${input.deletedAt}::timestamptz)`,
      }).where(and(eq(orders.tenantId, tenantId), eq(orders.memberId, input.memberId)));
      await tx.insert(metaCapiConsentEvidence).select(tx.select({
        tenantId: metaCapiConsentEvidence.tenantId, orderId: metaCapiConsentEvidence.orderId,
        decision: sql<'withdrawn'>`'withdrawn'`.as('decision'), occurredAt: sql<string>`${input.deletedAt}::timestamptz`.as('occurred_at'),
        textVersion: metaCapiConsentEvidence.textVersion, textSnapshot: metaCapiConsentEvidence.textSnapshot,
        source: sql<string>`'member-erasure'`.as('source'),
      }).from(metaCapiConsentEvidence).innerJoin(orders, and(
        eq(orders.tenantId, metaCapiConsentEvidence.tenantId), eq(orders.id, metaCapiConsentEvidence.orderId),
      )).where(and(
        eq(orders.tenantId, tenantId), eq(orders.memberId, input.memberId),
        eq(metaCapiConsentEvidence.tenantId, tenantId), eq(metaCapiConsentEvidence.decision, 'granted'),
      ))).onConflictDoNothing();
      await tx.delete(metaCapiOutbox).where(and(
        eq(metaCapiOutbox.tenantId, tenantId),
        exists(tx.select({ id: orders.id }).from(orders).where(and(
          eq(orders.tenantId, tenantId), eq(orders.memberId, input.memberId), eq(orders.id, metaCapiOutbox.orderId),
        ))),
      ));
      const snapshotOrder = and(
        eq(orders.tenantId, tenantId),
        eq(checkoutSnapshots.providerSessionId, sql`${orders.providerObjectIds}->>'checkoutSession'`),
      );
      await tx.update(checkoutSnapshots).set({ shipping: sql`${checkoutSnapshots.shipping} - 'phone'` }).where(and(
        eq(checkoutSnapshots.tenantId, tenantId),
        or(
          exists(tx.select({ id: orders.id }).from(orders).where(and(snapshotOrder, eq(orders.memberId, input.memberId)))),
          and(
            notExists(tx.select({ id: orders.id }).from(orders).where(snapshotOrder)),
            exists(tx.select({ id: couponCheckoutSessions.id }).from(couponCheckoutSessions).where(and(
              eq(couponCheckoutSessions.tenantId, tenantId),
              eq(couponCheckoutSessions.providerSessionId, checkoutSnapshots.providerSessionId),
              sql`lower(${couponCheckoutSessions.memberEmail}) = lower(${member.email})`,
            ))),
          ),
        ),
      ));
      const erasedAddress = sql`jsonb_build_object('name', ${input.postAuthorDisplay}::text, 'line1', ${input.postAuthorDisplay}::text, 'line2', null)`;
      await tx.update(orders).set({
        shipping: sql`(case
          when jsonb_typeof(${orders.shipping}->'address') = 'object'
            then jsonb_set(${orders.shipping}, '{address}', (${orders.shipping}->'address') || ${erasedAddress})
          when jsonb_typeof(${orders.shipping}->'address') <> 'null'
            then jsonb_set(${orders.shipping}, '{address}', ${erasedAddress})
          else ${orders.shipping}
        end - 'corrections') || jsonb_build_object('phone', null)`,
      }).where(and(
        eq(orders.tenantId, tenantId), eq(orders.memberId, input.memberId), isNotNull(orders.shipping),
        sql`jsonb_typeof(${orders.shipping}) = 'object'`,
      ));
      await tx.update(emailOutbox).set({
        payload: sql`jsonb_set(${emailOutbox.payload}, '{purchase,delivery,address}', (${emailOutbox.payload}#>'{purchase,delivery,address}') || jsonb_build_object('name', ${input.postAuthorDisplay}::text, 'line1', ${input.postAuthorDisplay}::text, 'line2', null))`,
      }).where(and(
        eq(emailOutbox.tenantId, tenantId),
        sql`lower(btrim(${emailOutbox.to})) = ${normalizeEmail(member.email)}`,
        sql`jsonb_typeof(${emailOutbox.payload}#>'{purchase,delivery,address}') = 'object'`,
      ));
      await tx.update(orders).set({ lines: erasedPersonalizationLines(orders.lines, input.postAuthorDisplay) }).where(and(
        eq(orders.tenantId, tenantId), eq(orders.memberId, input.memberId), linesHavePersonalization(orders.lines),
      ));
      await tx.update(checkoutSnapshots).set({ lines: erasedPersonalizationLines(checkoutSnapshots.lines, input.postAuthorDisplay) }).where(and(
        eq(checkoutSnapshots.tenantId, tenantId),
        linesHavePersonalization(checkoutSnapshots.lines),
        exists(tx.select({ id: orders.id }).from(orders).where(and(
          eq(orders.tenantId, tenantId),
          eq(orders.memberId, input.memberId),
          eq(checkoutSnapshots.providerSessionId, sql`${orders.providerObjectIds}->>'checkoutSession'`),
        ))),
      ));
      await tx.update(emailOutbox).set({ payload: erasedPurchasePersonalizations(emailOutbox.payload, input.postAuthorDisplay) }).where(and(
        eq(emailOutbox.tenantId, tenantId),
        sql`lower(btrim(${emailOutbox.to})) = ${normalizeEmail(member.email)}`,
        purchaseHasPersonalizations(emailOutbox.payload),
      ));
      await tx.update(emailOutbox).set({
        payload: sql`jsonb_set(${emailOutbox.payload}, '{shipment,delivery,address}', (${emailOutbox.payload}#>'{shipment,delivery,address}') || jsonb_build_object('name', ${input.postAuthorDisplay}::text, 'line1', ${input.postAuthorDisplay}::text, 'line2', null))`,
      }).where(and(
        eq(emailOutbox.tenantId, tenantId),
        sql`lower(btrim(${emailOutbox.to})) = ${normalizeEmail(member.email)}`,
        sql`jsonb_typeof(${emailOutbox.payload}#>'{shipment,delivery,address}') = 'object'`,
      ));
      const markedCampaignSends = await markSendsByAddressOrConsent(tx, tenantId, { memberId: input.memberId, email: member.email, at: input.deletedAt });
      await scrubMemberEmailEvents(tx, tenantId, {
        memberId: input.memberId, email: member.email, emailHmac: emailHmac.compute(tenantId, member.email), markedCampaignSends,
      }, emailHmac);
      await eraseMarketingDeliveryPayloads(tx, tenantId, { memberId: input.memberId, email: member.email, deletedAt: input.deletedAt });
      const contactIds = await eraseMarketingMemberContact(tx, tenantId, { ...input, email: normalizeEmail(member.email) }, emailHmac);
      const sendOwner = { memberId: input.memberId, contactIds, at: input.deletedAt };
      await markOwnerSendsRedacted(tx, tenantId, sendOwner);
      await cancelOwnedQueuedSends(tx, tenantId, sendOwner);
      const buyerAttachmentKeys = await eraseBuyerConversations(tx, tenantId, { memberId: input.memberId, contactIds, erasedAt: input.deletedAt });

      await tx.insert(erasedMemberImports).values({
        memberId: member.id,
        tenantId,
        legacyId: member.legacyId,
        emailHmac: emailHmac.compute(tenantId, member.email),
        erasedAt: input.deletedAt,
      }).onConflictDoNothing({ target: [erasedMemberImports.tenantId, erasedMemberImports.memberId] });

      await tx.update(consents).set({ retentionStartedAt: input.deletedAt }).where(and(
        eq(consents.tenantId, tenantId),
        or(eq(consents.userId, member.userId), eq(consents.email, member.email)),
        isNull(consents.retentionStartedAt),
      ));
      await tx.update(marketingConsents).set({ retentionStartedAt: input.deletedAt }).where(and(
        eq(marketingConsents.tenantId, tenantId),
        or(eq(marketingConsents.memberId, member.id), eq(marketingConsents.email, member.email)),
        isNull(marketingConsents.retentionStartedAt),
      ));

      await tx
        .update(productGrants)
        .set({ expiresAt: input.deletedAt, legacyId: null })
        .where(
          and(
            eq(productGrants.tenantId, tenantId),
            eq(productGrants.memberId, input.memberId),
            or(
              isNull(productGrants.expiresAt),
              sql`${productGrants.expiresAt}::timestamptz > ${input.deletedAt}::timestamptz`,
            ),
          ),
        );

      const closedSubscriptions = await tx
        .update(memberSubscriptions)
        .set({ status: 'canceled', cancelAtPeriodEnd: true, updatedAt: input.deletedAt })
        .where(
          and(
            eq(memberSubscriptions.tenantId, tenantId),
            eq(memberSubscriptions.memberId, input.memberId),
            ne(memberSubscriptions.status, 'canceled'),
          ),
        )
        .returning({
          id: memberSubscriptions.id,
          provider: memberSubscriptions.provider,
          providerSubscriptionId: memberSubscriptions.providerSubscriptionId,
          mode: memberSubscriptions.mode,
        });

      await tx
        .update(posts)
        .set({ authorDisplay: input.postAuthorDisplay })
        .where(and(eq(posts.tenantId, tenantId), eq(posts.authorUserId, member.userId)));
      await tx
        .update(postReports)
        .set({ reporterDisplay: input.postAuthorDisplay })
        .where(and(
          eq(postReports.tenantId, tenantId),
          eq(postReports.reporterUserId, member.userId),
        ));

      await tx
        .update(dmReports)
        .set({
          reporterDisplay: input.postAuthorDisplay,
          snapshot: erasedDmSnapshot(input.postAuthorDisplay, true),
        })
        .where(and(eq(dmReports.tenantId, tenantId), eq(dmReports.reporterUserId, member.userId)));
      await tx
        .update(dmReports)
        .set({
          reportedDisplay: input.postAuthorDisplay,
          snapshot: erasedDmSnapshot(input.postAuthorDisplay, false),
        })
        .where(and(eq(dmReports.tenantId, tenantId), eq(dmReports.reportedUserId, member.userId)));
      await tx
        .delete(memberBlocks)
        .where(and(
          eq(memberBlocks.tenantId, tenantId),
          or(
            eq(memberBlocks.blockerUserId, member.userId),
            eq(memberBlocks.blockedUserId, member.userId),
          ),
        ));

      const stripeCustomerId = member.externalCustomerIds['stripe'];
      await tx.delete(providerCustomerOwners).where(and(
        eq(providerCustomerOwners.tenantId, tenantId),
        or(
          eq(providerCustomerOwners.memberId, input.memberId),
          stripeCustomerId === undefined ? undefined : and(
            eq(providerCustomerOwners.provider, 'stripe'),
            eq(providerCustomerOwners.customerId, stripeCustomerId),
          ),
        ),
      ));

      await tx.delete(staffListLayouts).where(and(
        eq(staffListLayouts.tenantId, tenantId),
        eq(staffListLayouts.userId, member.userId),
      ));

      await tx.delete(pushDevices).where(and(
        eq(pushDevices.tenantId, tenantId),
        eq(pushDevices.userId, member.userId),
      ));

      await tx
        .update(members)
        .set({
          userId: input.severedUserId,
          email: input.tombstoneEmail,
          displayName: null,
          tags: [],
          marketingConsents: {},
          externalCustomerIds: {},
          legacyId: null,
          avatarUrl: null,
          deletedAt: input.deletedAt,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
        })
        .where(and(eq(members.tenantId, tenantId), eq(members.id, input.memberId)));

      await tx.insert(suppressions).values({
        id: sql`gen_random_uuid()::text`, tenantId, email: null,
        emailHmac: emailHmac.compute(tenantId, member.email), reason: 'erasure',
        sourceRef: input.memberId, createdAt: input.deletedAt,
      }).onConflictDoNothing();
      await eraseMemberSendSubjects(tx, tenantId, { ...input, email: member.email });
      await failPendingFreeCheckoutsOfErasedBuyer(tx, tenantId, { email: member.email, now: input.deletedAt });
      await tx
        .update(couponRedemptions)
        .set({ email: input.tombstoneEmail })
        .where(and(
          eq(couponRedemptions.tenantId, tenantId),
          eq(couponRedemptions.memberId, input.memberId),
        ));
      await tx
        .update(couponCheckoutSessions)
        .set({ memberEmail: input.tombstoneEmail })
        .where(and(
          eq(couponCheckoutSessions.tenantId, tenantId),
          sql`lower(${couponCheckoutSessions.memberEmail}) = lower(${member.email})`,
        ));

      const eventRows = await tx
        .select({ id: emailEvents.id, meta: emailEvents.meta })
        .from(emailEvents)
        .where(
          and(
            eq(emailEvents.tenantId, tenantId),
            isNotNull(emailEvents.meta),
            sql`${emailEvents.meta}::text ilike ${containsPattern(member.email)} escape '\\'`,
          ),
        );
      for (const event of eventRows) {
        if (event.meta === null) continue;
        const meta = replaceEmailInMeta(event.meta, member.email, input.tombstoneEmail);
        if (JSON.stringify(meta) === JSON.stringify(event.meta)) continue;
        await tx
          .update(emailEvents)
          .set({ meta })
          .where(and(eq(emailEvents.tenantId, tenantId), eq(emailEvents.id, event.id)));
      }

      await eraseWorkspaceOAuth2(tx, tenantId, member.userId);
      const memberLinks = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(members)
        .where(eq(members.userId, member.userId));
      const staffLinks = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(tenantAdmins)
        .where(eq(tenantAdmins.userId, member.userId));
      const invitationLinks = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(tenantAdminInvitations)
        .where(eq(tenantAdminInvitations.userId, member.userId));
      const organizationLinks = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(organizationMembers)
        .where(eq(organizationMembers.userId, member.userId));
      const linked = (memberLinks[0]?.value ?? 0) + (staffLinks[0]?.value ?? 0)
        + (invitationLinks[0]?.value ?? 0) + (organizationLinks[0]?.value ?? 0);
      if (openErasureRequest !== undefined) {
        await tx
          .update(memberErasureRequests)
          .set({
            status: 'completed',
            resolvedAt: input.deletedAt,
            resolvedByUserId: null,
            resolutionNote: null,
          })
          .where(
            and(
              eq(memberErasureRequests.tenantId, tenantId),
              eq(memberErasureRequests.id, openErasureRequest.id),
              eq(memberErasureRequests.status, 'open'),
            ),
          );
        await tx.insert(memberErasureRequestEvents).values({
          id: sql`gen_random_uuid()::text`,
          tenantId,
          requestId: openErasureRequest.id,
          type: 'completed',
          actorUserId: null,
          meta: null,
          occurredAt: input.deletedAt,
          createdAt: input.deletedAt,
        });
      }
      if (linked > 0) {
        return {
          alreadyDeleted: false,
          authUserErased: false,
          deletedTeamInvitations: deletedInvitations.length,
          erasureRequestId: openErasureRequest?.id ?? null,
          avatarUrl: member.avatarUrl,
          closedSubscriptions,
          ...(buyerAttachmentKeys.length === 0 ? {} : { buyerAttachmentKeys }),
        };
      }

      await tx.delete(user).where(eq(user.id, member.userId));
      return {
        alreadyDeleted: false,
        authUserErased: true,
        deletedTeamInvitations: deletedInvitations.length,
        erasureRequestId: openErasureRequest?.id ?? null,
        avatarUrl: member.avatarUrl,
        closedSubscriptions,
          ...(buyerAttachmentKeys.length === 0 ? {} : { buyerAttachmentKeys }),
      };
    }, { isolationLevel: 'read committed' }),
});

// A legacy (tenant, member, product) unique index still predates the mode column and remains
// until a separate, owner-reviewed migration retires it, so the two modes cannot both hold a row
// for the same member+product. A live grant reclaims the row from stray test data; a test grant
// yields to an existing live one instead of raising an unarbitrated unique_violation.
const reclaimGrantRowForMode = async (
  tx: Db,
  tenantId: string,
  memberId: string,
  productId: string,
  mode: 'live' | 'test',
): Promise<'blocked' | 'clear'> => {
  const otherMode = mode === 'live' ? 'test' : 'live';
  const otherModeRow = and(
    eq(productGrants.tenantId, tenantId),
    eq(productGrants.memberId, memberId),
    eq(productGrants.productId, productId),
    eq(productGrants.mode, otherMode),
  );
  const [conflicting] = await tx.select({ id: productGrants.id }).from(productGrants).where(otherModeRow);
  if (conflicting === undefined) return 'clear';
  if (mode === 'test') return 'blocked';
  await tx.delete(productGrants).where(otherModeRow);
  return 'clear';
};

export const createProductGrantRepository = (db: Db): ProductGrantRepository => ({
  findById: async (tenantId, grantId) => {
    const rows = await db
      .select()
      .from(productGrants)
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
      .limit(1);
    const row = rows[0];
    return row ? parseGrant(row) : null;
  },
  findGrant: async (tenantId, memberId, productId, mode = 'live') => {
    const rows = await db
      .select()
      .from(productGrants)
      .where(
        and(
          eq(productGrants.mode, mode),
          eq(productGrants.tenantId, tenantId),
          eq(productGrants.memberId, memberId),
          eq(productGrants.productId, productId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? parseGrant(row) : null;
  },
  createGrant: async (tenantId, grant) => db.transaction(async (tx) => {
    const reclaimed = await reclaimGrantRowForMode(tx, tenantId, grant.memberId, grant.productId, grant.mode);
    if (reclaimed === 'blocked') return false;
    const rows = await tx
      .insert(productGrants)
      .values({
        mode: grant.mode,
        id: grant.id,
        tenantId,
        memberId: grant.memberId,
        productId: grant.productId,
        source: grant.source,
        startsAt: grant.startsAt,
        expiresAt: grant.expiresAt,
        legacyId: grant.legacyId,
        createdAt: grant.createdAt,
      })
      .onConflictDoNothing({
        target: [productGrants.tenantId, productGrants.memberId, productGrants.productId, productGrants.mode],
      })
      .returning();
    const row = rows[0];
    if (row === undefined) return false;
    await appendGrantMemberEvent(tx, {
      tenantId,
      memberId: row.memberId,
      type: 'grant',
      payload: {
        grantId: row.id,
        productId: row.productId,
        source: row.source,
        startsAt: row.startsAt,
        expiresAt: row.expiresAt,
      },
      occurredAt: row.createdAt,
    }, row.eventRevision);
    return true;
  }),
  setGrantWindow: async (tenantId, grantId, window) => db.transaction(async (tx) => {
    const [current] = await tx.select().from(productGrants)
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
      .for('update');
    if (current === undefined) return null;
    const { expected } = window;
    if (expected !== undefined && (current.memberId !== expected.memberId
      || !isSameMoment(current.startsAt, expected.startsAt) || !isSameMoment(current.expiresAt, expected.expiresAt))) return 'changed';
    if (current.startsAt === window.startsAt && current.expiresAt === window.expiresAt) {
      if (current.transferredFromMemberId !== null) {
        await tx.update(productGrants)
          .set({ transferredFromMemberId: null })
          .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)));
      }
      return parseGrant(current);
    }
    const rows = await tx
      .update(productGrants)
      .set({
        startsAt: window.startsAt,
        expiresAt: window.expiresAt,
        transferredFromMemberId: null,
        eventRevision: current.eventRevision + 1,
      })
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
      .returning();
    const row = rows[0];
    if (row === undefined) return null;
    await appendGrantMemberEvent(tx, {
      tenantId,
      memberId: row.memberId,
      type: 'grant',
      payload: {
        grantId: row.id,
        productId: row.productId,
        source: row.source,
        startsAt: row.startsAt,
        expiresAt: row.expiresAt,
      },
      occurredAt: window.occurredAt,
    }, row.eventRevision);
    return parseGrant(row);
  }, { isolationLevel: 'read committed' }),
  revokeGrant: async (tenantId, grantId, expiresAt) => db.transaction(async (tx) => {
    const [current] = await tx.select().from(productGrants)
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
      .for('update');
    if (current === undefined) return null;
    if (current.expiresAt === expiresAt) return parseGrant(current);
    const rows = await tx
      .update(productGrants)
      .set({ expiresAt, eventRevision: current.eventRevision + 1 })
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, grantId)))
      .returning();
    const row = rows[0];
    if (row === undefined) return null;
    await appendGrantMemberEvent(tx, {
      tenantId,
      memberId: row.memberId,
      type: 'revoke',
      payload: { grantId: row.id, productId: row.productId, expiresAt },
      occurredAt: expiresAt,
    }, row.eventRevision);
    return parseGrant(row);
  }, { isolationLevel: 'read committed' }),
  listForMemberWithProductNames: async (tenantId, memberId, now) =>
    (
      await db
        .select({
          mode: productGrants.mode,
          id: productGrants.id,
          productId: productGrants.productId,
          productName: products.title,
          startsAt: productGrants.startsAt,
          expiresAt: productGrants.expiresAt,
          source: productGrants.source,
          active: sql<boolean>`(${productGrants.startsAt}::timestamptz <= ${now}::timestamptz and (${productGrants.expiresAt} is null or ${productGrants.expiresAt}::timestamptz >= ${now}::timestamptz))`,
        })
        .from(productGrants)
        .innerJoin(products, and(eq(productGrants.productId, products.id), eq(products.tenantId, tenantId)))
        .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)))
        .orderBy(asc(productGrants.createdAt))
    ).map(parseMemberGrant),
  listActiveForMember: async (tenantId, memberId, now) =>
    (
      await db
        .select()
        .from(productGrants)
        .where(
          and(
            eq(productGrants.tenantId, tenantId), eq(productGrants.mode, 'live'),
            eq(productGrants.memberId, memberId),
            sql`${productGrants.startsAt}::timestamptz <= ${now}::timestamptz`,
            sql`(${productGrants.expiresAt} is null or ${productGrants.expiresAt}::timestamptz >= ${now}::timestamptz)`,
          ),
        )
        .orderBy(asc(productGrants.createdAt))
    ).map(parseGrant),
  listGrantedProducts: async (tenantId, memberId) =>
    (
      await db
        .select({
          id: products.id,
          tenantId: products.tenantId,
          type: products.type,
          slug: products.slug,
          title: products.title,
          description: products.description,
          coverUrl: products.coverUrl,
          images: products.images,
          priceCents: products.priceCents,
          vatRate: products.vatRate,
          vatExemptionBasis: products.vatExemptionBasis,
          currency: products.currency,
          visibility: products.visibility,
          salesChannel: products.salesChannel,
          deliveryMethod: products.deliveryMethod,
          published: products.published,
          accessItems: products.accessItems,
          legacyId: products.legacyId,
          createdAt: products.createdAt,
        })
        .from(productGrants)
        .innerJoin(
          products,
          and(eq(productGrants.productId, products.id), eq(products.tenantId, tenantId)),
        )
        .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.mode, 'live'), eq(productGrants.memberId, memberId)))
        .orderBy(asc(productGrants.createdAt))
    ).map(parseProduct),
});

const parseProductPrice = (price: ProductPrice): ProductPrice => productPriceSchema.parse(price);

const parseSubscription = (subscription: MemberSubscription): MemberSubscription =>
  memberSubscriptionSchema.parse(subscription);

export const createProductPriceRepository = (db: Db): ProductPriceRepository => ({
  listByProduct: async (tenantId, productId) =>
    (
      await db
        .select()
        .from(productPrices)
        .where(and(eq(productPrices.tenantId, tenantId), eq(productPrices.productId, productId)))
        .orderBy(asc(productPrices.createdAt))
    ).map(parseProductPrice),
  listActiveByProducts: async (tenantId, productIds) => {
    if (productIds.length === 0) return [];
    return (
      await db
        .select()
        .from(productPrices)
        .where(
          and(
            eq(productPrices.tenantId, tenantId),
            eq(productPrices.active, true),
            eq(productPrices.imported, false),
            inArray(productPrices.productId, productIds),
          ),
        )
        .orderBy(asc(productPrices.createdAt))
    ).map(parseProductPrice);
  },
  findById: async (tenantId, id) => {
    const rows = await db
      .select()
      .from(productPrices)
      .where(and(eq(productPrices.tenantId, tenantId), eq(productPrices.id, id)))
      .limit(1);
    const row = rows[0];
    return row ? parseProductPrice(row) : null;
  },
  create: async (tenantId, price) => {
    await db.insert(productPrices).values({
      id: price.id,
      tenantId,
      productId: price.productId,
      kind: price.kind,
      interval: price.interval,
      amountCents: price.amountCents,
      currency: price.currency,
      active: price.imported === true ? false : price.active,
      imported: price.imported ?? false,
      providerPriceId: price.providerPriceId ?? null,
      intervalCount: price.intervalCount ?? 1,
      createdAt: price.createdAt,
    });
  },
  setActive: async (tenantId, id, active) => {
    const rows = await db
      .update(productPrices)
      .set({ active })
      .where(and(eq(productPrices.tenantId, tenantId), eq(productPrices.id, id), ...(active ? [eq(productPrices.imported, false)] : [])))
      .returning();
    const row = rows[0];
    return row ? parseProductPrice(row) : null;
  },
});

export const createOrderRepository = (
  db: Db,
): OrderRepository & OrderDetailRepository & MemberOrderListReader & OrderListItemReader => {
  const conditionsFor = (tenantId: string, query: Omit<Parameters<OrderRepository['list']>[1], 'page' | 'pageSize'>): SQL[] => {
    const conditions: SQL[] = [eq(orders.tenantId, tenantId)];
    if (query.mode !== undefined) conditions.push(eq(orders.mode, query.mode));
    if (query.status !== undefined) conditions.push(eq(orders.status, query.status));
    if (query.productId !== undefined) conditions.push(sql`(${orders.productId} = ${query.productId} OR ${orders.lines} @> ${JSON.stringify([{ productId: query.productId }])}::jsonb)`);
    if (query.kind !== undefined) conditions.push(eq(orders.kind, query.kind));
    if (query.source !== undefined) conditions.push(query.source === 'none' && query.sourceMatch !== 'exact'
      ? isNull(orders.attribution)
      : sql`${orders.attribution}->>'utmSource' = ${query.source}`);
    if (query.couponId !== undefined) conditions.push(eq(orders.couponId, query.couponId));
    if (query.fulfilmentStatus !== undefined) conditions.push(eq(orders.fulfilmentStatus, query.fulfilmentStatus));
    if (query.invoice !== undefined) {
      const invoiced = sql`EXISTS (SELECT 1 FROM ${invoices} WHERE ${invoices.tenantId} = ${orders.tenantId} AND ${invoices.orderId} = ${orders.id})`;
      conditions.push(query.invoice === 'with' ? invoiced : sql`NOT ${invoiced}`);
    }
    if (query.billing === 'requested') conditions.push(isNotNull(orders.billing));
    if (query.billing === 'none') conditions.push(isNull(orders.billing));
    if (query.billing === 'company') conditions.push(sql`${orders.billing} IS NOT NULL AND ${orders.billing}->>'nip' IS NOT NULL`);
    if (query.billing === 'private') conditions.push(sql`${orders.billing} IS NOT NULL AND ${orders.billing}->>'nip' IS NULL`);
    if (query.invoiceRequested === 'yes') conditions.push(eq(orders.invoiceRequested, true));
    if (query.invoiceRequested === 'no') conditions.push(eq(orders.invoiceRequested, false));
    if (query.invoiceRequested === 'unknown') conditions.push(isNull(orders.invoiceRequested));
    if (query.search !== undefined) {
      const pattern = `%${query.search.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
      const search = or(
        ilike(members.email, pattern),
        ilike(members.displayName, pattern),
        ilike(products.title, pattern),
      );
      if (search) conditions.push(search);
    }
    return conditions;
  };

  const selectListRows = () => db
    .select({
      order: orders,
      labelShipment: { provider: orderShipments.provider, providerShipmentId: orderShipments.providerShipmentId, boughtAt: orderShipments.boughtAt, status: orderShipments.status, trackingNumber: orderShipments.trackingNumber },
      memberEmail: members.email,
      memberName: members.displayName,
      productTitle: products.title,
      couponCode: coupons.code,
      salesLinkTitle: salesLinks.title,
    })
    .from(orders)
    .leftJoin(orderShipments, and(eq(orderShipments.tenantId, orders.tenantId), eq(orderShipments.orderId, orders.id)))
    .innerJoin(members, and(eq(orders.memberId, members.id), eq(members.tenantId, orders.tenantId)))
    .innerJoin(products, and(eq(orders.productId, products.id), eq(products.tenantId, orders.tenantId)))
    .leftJoin(salesLinks, and(eq(orders.salesLinkId, salesLinks.id), eq(salesLinks.tenantId, orders.tenantId)))
    .leftJoin(coupons, and(eq(orders.couponId, coupons.id), eq(coupons.tenantId, orders.tenantId)));

  const orderByFor = (query: Pick<Parameters<OrderRepository['list']>[1], 'sortBy' | 'sortDirection'>): SQL[] => {
    const descending = query.sortDirection !== 'asc';
    if (query.sortBy === 'amountCents') {
      const direction = descending ? desc : asc;
      return [direction(orders.amountCents), direction(orders.createdAt), direction(orders.id)];
    }
    return descending
      ? [sql`${orders.createdAt} DESC NULLS LAST`, desc(orders.id)]
      : [sql`${orders.createdAt} ASC NULLS FIRST`, asc(orders.id)];
  };

  const IN_CHUNK_SIZE = 5000;

  const toListItems = async (tenantId: string, rows: Awaited<ReturnType<typeof selectListRows>>): Promise<OrderListItem[]> => {
    if (rows.length === 0) return [];
    const orderIds = rows.map((row) => row.order.id);
    const cancelledOrderIds = rows.flatMap((row) => row.order.cancelReason == null ? [] : [row.order.id]);
    const primaryInvoiceByOrder = new Map<string, typeof invoices.$inferSelect>();
    const multipleInvoiceOrders = new Set<string>();
    const readInvoices = async () => {
      for (let offset = 0; offset < orderIds.length; offset += IN_CHUNK_SIZE) {
        const batch = await db.select().from(invoices)
          .where(and(eq(invoices.tenantId, tenantId), inArray(invoices.orderId, orderIds.slice(offset, offset + IN_CHUNK_SIZE))))
          .orderBy(desc(sql`${invoices.status} <> 'failed'`), desc(invoices.createdAt), desc(invoices.id));
        for (const invoice of batch) {
          if (primaryInvoiceByOrder.has(invoice.orderId)) multipleInvoiceOrders.add(invoice.orderId);
          else primaryInvoiceByOrder.set(invoice.orderId, invoice);
        }
      }
    };
    const refundJobStatusByOrder = new Map<string, (typeof orderRefundJobs.$inferSelect)['status']>();
    const readRefundJobs = async () => {
      for (let offset = 0; offset < cancelledOrderIds.length; offset += IN_CHUNK_SIZE) {
        const batch = await db
          .select({ orderId: orderRefundJobs.orderId, status: orderRefundJobs.status })
          .from(orderRefundJobs)
          .where(and(eq(orderRefundJobs.tenantId, tenantId), inArray(orderRefundJobs.orderId, cancelledOrderIds.slice(offset, offset + IN_CHUNK_SIZE))));
        for (const job of batch) {
          if (!refundJobStatusByOrder.has(job.orderId)) refundJobStatusByOrder.set(job.orderId, job.status);
        }
      }
    };
    await Promise.all([readInvoices(), readRefundJobs()]);
    return rows.map((row) => orderListItemSchema.parse({
      ...normalizeOrderDates(row.order),
      label: orderLabel(row.labelShipment),
      memberEmail: row.memberEmail,
      memberName: row.memberName,
      productTitle: row.productTitle,
      couponCode: row.couponCode,
      salesLinkTitle: row.salesLinkTitle ?? undefined,
      invoice: primaryInvoiceByOrder.get(row.order.id) ?? null,
      hasMultipleInvoices: multipleInvoiceOrders.has(row.order.id),
      ...(row.order.cancelReason == null ? {} : {
        refundJobStatus: refundJobStatusByOrder.get(row.order.id) ?? null,
      }),
    }));
  };

  return {
    completeTestCheckout: async (tenantId, order) => db.transaction(async (tx) => {
      if (isDpdShipping(order.shipping)) throw new Error('DPD delivery is read-only');
      const [row] = await tx.update(orders).set({
        status: 'paid', paidAt: order.paidAt, providerObjectIds: order.providerObjectIds,
        billing: order.billing ?? null,
        invoiceRequested: order.invoiceRequested ?? null,
        attribution: order.attribution ?? null,
        shipping: order.shipping ?? null,
        fulfilmentStatus: order.fulfilmentStatus ?? null,
      }).where(and(eq(orders.tenantId, tenantId), eq(orders.id, order.id),
        eq(orders.mode, 'test'), eq(orders.status, 'pending'))).returning();
      if (row === undefined) return null;
      await appendMemberEvent(tx, memberEventSchema.parse({
        id: `purchase-paid:${row.id}`, tenantId, memberId: row.memberId, type: 'purchase',
        payload: { orderId: row.id, productId: row.productId, kind: row.kind, status: row.status,
          amountCents: row.amountCents, currency: row.currency, provider: row.provider },
        occurredAt: row.createdAt,
      }));
      return parseOrder(row);
    }),
    create: async (tenantId, order) => db.transaction(async (tx) => {
      if (isDpdShipping(order.shipping)) throw new Error('DPD delivery is read-only');
      if (order.salesLinkId != null) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-links:${tenantId}`}, 0))`);
      const rows = await tx
        .insert(orders)
        .values({
          mode: order.mode,
          id: order.id,
          tenantId,
          memberId: order.memberId,
          productId: order.productId,
          priceId: order.priceId,
          kind: order.kind,
          status: order.status,
          amountCents: order.amountCents,
          currency: order.currency,
          provider: order.provider,
          providerObjectIds: order.providerObjectIds,
          couponId: order.couponId,
          discountCents: order.discountCents,
          billing: order.billing ?? null,
          invoiceRequested: order.invoiceRequested ?? null,
          attribution: order.attribution ?? null,
          clientReference: order.clientReference ?? null,
          paidAt: order.paidAt ?? null,
          salesLinkId: order.salesLinkId ?? null,
          lines: order.lines ?? [],
          shipping: order.shipping ?? null,
          fulfilmentStatus: order.fulfilmentStatus ?? null,
          cancelReason: order.cancelReason ?? null,
          ...(order.verificationToken === undefined ? {} : { verificationToken: order.verificationToken }),
          createdAt: await subscriptionOrderCreatedAt(tx, tenantId, order),
        })
        .onConflictDoNothing()
        .returning();
      const row = rows[0];
      if (row === undefined) return;
      await appendMemberEvent(tx, memberEventSchema.parse({
        id: `purchase:${row.id}`,
        tenantId,
        memberId: row.memberId,
        type: 'purchase',
        payload: {
          orderId: row.id,
          productId: row.productId,
          kind: row.kind,
          status: row.status,
          amountCents: row.amountCents,
          currency: row.currency,
          provider: row.provider,
        },
        occurredAt: row.createdAt,
      }));
    }, { isolationLevel: 'read committed' }),
    findById: async (tenantId, id) => {
      const rows = await db
        .select({
          order: orders,
          labelShipment: { provider: orderShipments.provider, providerShipmentId: orderShipments.providerShipmentId, boughtAt: orderShipments.boughtAt, status: orderShipments.status, trackingNumber: orderShipments.trackingNumber },
          memberEmail: members.email,
          memberName: members.displayName,
          productTitle: products.title,
          couponCode: coupons.code,
          salesLinkTitle: salesLinks.title,
          hasMultipleInvoices: sql<boolean>`(SELECT count(*) > 1 FROM ${invoices} WHERE ${invoices.tenantId} = ${orders.tenantId} AND ${invoices.orderId} = ${orders.id})`,
        })
        .from(orders)
        .leftJoin(orderShipments, and(eq(orderShipments.tenantId, orders.tenantId), eq(orderShipments.orderId, orders.id)))
        .innerJoin(members, and(eq(orders.memberId, members.id), eq(members.tenantId, orders.tenantId)))
        .innerJoin(products, and(eq(orders.productId, products.id), eq(products.tenantId, orders.tenantId)))
        .leftJoin(salesLinks, and(eq(orders.salesLinkId, salesLinks.id), eq(salesLinks.tenantId, orders.tenantId)))
        .leftJoin(coupons, and(eq(orders.couponId, coupons.id), eq(coupons.tenantId, orders.tenantId)))
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, id)))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      const order = orderListItemSchema.parse({ ...normalizeOrderDates(row.order), ...row, label: orderLabel(row.labelShipment), salesLinkTitle: row.salesLinkTitle ?? undefined });
      const staffIds = [
        ...order.lines?.flatMap((line) => line.issuedBy === undefined ? [] : [line.issuedBy]) ?? [],
        ...order.shipment == null ? [] : [order.shipment.shippedBy],
      ];
      const displayNames = await createUserDisplayReader(db).findDisplayNames(tenantId, staffIds);
      return {
        ...order,
        lines: order.lines?.map((line) => ({
          ...line,
          issuedByDisplayName: line.issuedBy === undefined ? undefined : displayNames.get(line.issuedBy),
        })),
        ...order.shipment == null ? {} : {
          shipment: { ...order.shipment, shippedByDisplayName: displayNames.get(order.shipment.shippedBy) },
        },
      };
    },
    list: async (tenantId, query) => {
      const conditions = conditionsFor(tenantId, query);
      const countQuery = query.search === undefined
        ? db.select({ value: sql<number>`count(*)::int` }).from(orders).where(and(...conditions))
        : db
          .select({ value: sql<number>`count(*)::int` })
          .from(orders)
          .innerJoin(members, and(eq(orders.memberId, members.id), eq(members.tenantId, orders.tenantId)))
          .innerJoin(products, and(eq(orders.productId, products.id), eq(products.tenantId, orders.tenantId)))
          .where(and(...conditions));
      const [rows, totals, sourceRows] = await Promise.all([
        selectListRows()
          .where(and(...conditions))
          .orderBy(...orderByFor(query))
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize),
        countQuery,
        db.selectDistinct({ value: sql<string>`${orders.attribution}->>'utmSource'` })
          .from(orders).where(and(
            eq(orders.tenantId, tenantId),
            ...(query.mode === undefined ? [] : [eq(orders.mode, query.mode)]),
            sql`${orders.attribution}->>'utmSource' IS NOT NULL`,
          )).orderBy(sql`${orders.attribution}->>'utmSource'`),
      ]);
      return {
        orders: await toListItems(tenantId, rows),
        total: totals[0]?.value ?? 0,
        sources: sourceRows.map((row) => row.value),
      };
    },
    listAll: async (tenantId, query) => {
      const conditions = conditionsFor(tenantId, query);
      const rows = await selectListRows()
        .where(and(...conditions))
        .orderBy(...orderByFor(query));
      return toListItems(tenantId, rows);
    },
    listByIds: async (tenantId, orderIds) => {
      if (orderIds.length === 0) return [];
      const rows = await selectListRows()
        .where(and(eq(orders.tenantId, tenantId), inArray(orders.id, [...orderIds])));
      return toListItems(tenantId, rows);
    },
    listForMember: async (tenantId, memberId) => {
      const rows = await db
        .select({
          order: orders,
          labelShipment: { provider: orderShipments.provider, providerShipmentId: orderShipments.providerShipmentId, boughtAt: orderShipments.boughtAt, status: orderShipments.status, trackingNumber: orderShipments.trackingNumber },
          memberEmail: members.email,
          memberName: members.displayName,
          productTitle: products.title,
          couponCode: coupons.code,
        })
        .from(orders)
        .leftJoin(orderShipments, and(eq(orderShipments.tenantId, orders.tenantId), eq(orderShipments.orderId, orders.id)))
        .innerJoin(members, and(eq(orders.memberId, members.id), eq(members.tenantId, orders.tenantId)))
        .innerJoin(products, and(eq(orders.productId, products.id), eq(products.tenantId, orders.tenantId)))
        .leftJoin(coupons, and(eq(orders.couponId, coupons.id), eq(coupons.tenantId, orders.tenantId)))
        .where(and(eq(orders.tenantId, tenantId), eq(orders.memberId, memberId)))
        .orderBy(desc(orders.createdAt), desc(orders.id));
      return rows.map((row) => orderListItemSchema.omit({ hasMultipleInvoices: true }).parse({ ...normalizeOrderDates(row.order), ...row, label: orderLabel(row.labelShipment) }));
    },
    listBillingForMember: async (tenantId, memberId, page, pageSize) => {
      const memberCondition = and(
        eq(orders.tenantId, tenantId),
        eq(orders.memberId, memberId),
      );
      const visibleCondition = or(isNotNull(orders.billing), eq(invoices.provider, 'ksef'));
      const invoiceJoin = and(
        eq(invoices.tenantId, orders.tenantId),
        eq(invoices.orderId, orders.id),
        inArray(invoices.status, ['issued', 'delivered']),
      );
      const [rows, totals] = await Promise.all([
        db
          .select({
            id: orders.id,
            createdAt: orders.createdAt,
            billing: orders.billing,
            billingCorrection: orders.billingCorrection,
            invoiceId: invoices.id,
            invoiceStatus: invoices.status,
            invoiceProvider: invoices.provider,
          })
          .from(orders)
          .leftJoin(invoices, invoiceJoin)
          .where(and(memberCondition, visibleCondition))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db
          .select({ value: sql<number>`count(*)::int` })
          .from(orders)
          .leftJoin(invoices, invoiceJoin)
          .where(and(memberCondition, visibleCondition)),
      ]);
      return {
        orders: rows.map((row) => ({
          id: row.id,
          createdAt: row.createdAt,
          billing: effectiveInvoiceBilling({
            billing: row.billing === null ? null : orderBillingDataSchema.parse(row.billing),
            billingCorrection: row.billingCorrection === null ? null : billingDataSchema.parse(row.billingCorrection),
          }),
          invoice: row.invoiceId === null
            ? null
            : {
                id: row.invoiceId,
                status: row.invoiceStatus === 'delivered' ? 'delivered' as const : 'issued' as const,
                provider: row.invoiceProvider ?? '',
              },
        })),
        total: totals[0]?.value ?? 0,
      };
    },
    revenueSince: async (tenantId, sinceIso) =>
      db
        .select({
          currency: orders.currency,
          amountCents: sql<number>`coalesce(sum(${orders.amountCents}), 0)::int`,
        })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.mode, 'live'),
            eq(orders.status, 'paid'),
            isNull(orders.cancelReason),
            sql`${orderSoldAtSql} >= ${sinceIso}::timestamptz`,
          ),
        )
        .groupBy(orders.currency),
    countSince: async (tenantId, sinceIso) => {
      const rows = await db
        .select({ value: sql<number>`count(*)::int` })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.mode, 'live'),
            sql`${orderSoldAtSql} >= ${sinceIso}::timestamptz`,
          ),
        );
      return rows[0]?.value ?? 0;
    },
    listPaidWithoutGrant: async (tenantId, query) =>
      (
        await db
          .select({
            orderId: orders.id,
            createdAt: orders.createdAt,
            memberId: orders.memberId,
            memberEmail: members.email,
            productId: sql<string>`missing_line.product_id`,
            productTitle: sql<string>`missing_line.product_title`,
            kind: orders.kind,
            provider: orders.provider,
            amountCents: orders.amountCents,
            currency: orders.currency,
            providerObjectIds: orders.providerObjectIds,
          })
          .from(orders)
          .innerJoin(members, and(eq(orders.memberId, members.id), eq(members.tenantId, orders.tenantId)))
          .innerJoin(products, and(eq(orders.productId, products.id), eq(products.tenantId, orders.tenantId)))
          .innerJoin(sql`LATERAL (
            SELECT line->>'productId' AS product_id, line->>'name' AS product_title
            FROM jsonb_array_elements(
              CASE WHEN jsonb_array_length(${orders.lines}) > 0 THEN ${orders.lines}
                ELSE jsonb_build_array(jsonb_build_object('productId', ${orders.productId}, 'name', ${products.title}, 'productType', ${products.type})) END
            ) WITH ORDINALITY AS entries(line, position)
            WHERE line->>'productType' NOT IN ('physical', 'shipping')
              AND NOT EXISTS (SELECT 1 FROM product_grants g
                WHERE g.tenant_id = ${orders.tenantId} AND g.member_id = ${orders.memberId}
                  AND g.product_id = line->>'productId' AND g.mode = ${orders.mode})
            ORDER BY position
            LIMIT 1
          ) missing_line`, sql`true`)
          .where(
            and(
              eq(orders.tenantId, tenantId),
              eq(orders.mode, 'live'),
              eq(orders.status, 'paid'),
              isNull(orders.cancelReason),
              sql`${orderSoldAtSql} <= ${query.paidBefore}::timestamptz`,
            ),
          )
          .orderBy(desc(orderSoldAtSql), desc(orders.id))
          .limit(query.limit)
      ).map((row) => paidWithoutGrantRowSchema.parse(row)),
  };
};

export const createPaymentRefundRepository = (db: Db): PaymentRefundRepository => ({
  findOrderByProviderObjectIds: async (tenantId, providerObjectIds, mode, provider) => {
    const matches = Object.entries(orderProviderIdentifiers(providerObjectIds)).map(
      ([key, value]) => key === 'checkoutSession'
        ? sql`${orders.providerObjectIds} ? 'checkoutSession' and ${orders.providerObjectIds} ->> 'checkoutSession' = ${value}`
        : sql`${orders.providerObjectIds} ->> ${key} = ${value}`,
    );
    if (matches.length === 0) return null;
    const rows = await db
      .select()
      .from(orders)
      .where(and(
        eq(orders.tenantId, tenantId),
        ...(mode === undefined ? [] : [eq(orders.mode, mode)]),
        ...(provider === undefined ? [] : [eq(orders.provider, provider)]),
        or(...matches),
      ))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(1);
    const row = rows[0];
    return row ? parseOrder(row) : null;
  },
  findLatestSubscriptionOrder: async (tenantId, providerSubscriptionId, mode, exceptInvoiceId) => {
    const rows = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          sql`${orders.providerObjectIds} ->> 'subscription' = ${providerSubscriptionId}`,
          ...(mode === undefined ? [] : [eq(orders.mode, mode)]),
          ...(exceptInvoiceId === undefined ? [] : [sql`${orders.providerObjectIds} ->> 'invoice' IS DISTINCT FROM ${exceptInvoiceId}`]),
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(1);
    const row = rows[0];
    return row ? parseOrder(row) : null;
  },
  hasOtherFailedSubscriptionInvoice: async (tenantId, providerSubscriptionId, mode, paidInvoiceId) => {
    const [row] = await db.select({ id: orders.id }).from(orders).where(and(
      eq(orders.tenantId, tenantId),
      eq(orders.mode, mode),
      eq(orders.provider, 'stripe'),
      eq(orders.status, 'failed'),
      sql`${orders.providerObjectIds} ->> 'subscription' = ${providerSubscriptionId}`,
      sql`${orders.providerObjectIds} ->> 'invoice' IS DISTINCT FROM ${paidInvoiceId}`,
    )).limit(1);
    return row !== undefined;
  },
  listAccessRetainingOrdersForMemberProduct: async (tenantId, memberId, productId) => {
    const rows = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.memberId, memberId),
          sql`(${orders.productId} = ${productId} OR ${orders.lines} @> ${JSON.stringify([{ productId }])}::jsonb)`,
          inArray(orders.status, [...ACCESS_RETAINING_ORDER_STATUSES]),
          isNull(orders.cancelReason),
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id));
    return rows.map(parseOrder);
  },
  markOrderRefunded: async (tenantId, orderId) => {
    const rows = await db
      .update(orders)
      .set({ status: 'refunded' })
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          sql`${orders.status} <> 'refunded'`,
        ),
      )
      .returning();
    const row = rows[0];
    return row ? parseOrder(row) : null;
  },
  attachPaymentReferences: async (tenantId, orderId, references) => {
    if (Object.keys(references).length === 0) return;
    const additions = JSON.stringify(references);
    await db
      .update(orders)
      .set({ providerObjectIds: sql`${additions}::jsonb || ${orders.providerObjectIds}` })
      .where(and(
        eq(orders.tenantId, tenantId),
        eq(orders.id, orderId),
        sql`not (${orders.providerObjectIds} ?& array(select jsonb_object_keys(${additions}::jsonb)))`,
      ));
  },
  markOrderPaid: async (tenantId, orderId, references, paidAt, settlement) => {
    const additions = JSON.stringify(references);
    const rows = await db
      .update(orders)
      .set({
        status: 'paid',
        paidAt,
        providerObjectIds: sql`(${orders.providerObjectIds} - 'paymentIntent' - 'charge') || ${additions}::jsonb`,
        ...settlement,
        lines: sql`order_single_product_line(${orders.tenantId}, ${orders.productId}, ${settlement.amountCents + settlement.discountCents}::integer)`,
      })
      .where(and(
        eq(orders.tenantId, tenantId),
        eq(orders.id, orderId),
        eq(orders.status, 'failed'),
      ))
      .returning();
    const row = rows[0];
    return row ? parseOrder(row) : null;
  },
  markOrderPartiallyRefunded: async (tenantId, orderId) => {
    const rows = await db
      .update(orders)
      .set({ status: 'partially_refunded' })
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, orderId),
          eq(orders.status, 'paid'),
        ),
      )
      .returning();
    const row = rows[0];
    return row ? parseOrder(row) : null;
  },
  revokeTransferredAccess: async (tenantId, { originMemberId, productId, mode, at, keep }) => {
    const grants = createProductGrantRepository(db);
    const attempted = new Set<string>();
    let revoked = 0;
    for (;;) {
      const rows = await db
        .select({ id: productGrants.id })
        .from(productGrants)
        .where(and(
          eq(productGrants.tenantId, tenantId),
          eq(productGrants.transferredFromMemberId, originMemberId),
          ne(productGrants.memberId, originMemberId),
          eq(productGrants.productId, productId),
          eq(productGrants.mode, mode),
          or(isNull(productGrants.expiresAt), gt(productGrants.expiresAt, at)),
        ))
        .orderBy(productGrants.id)
        .for('update');
      const excess = rows.slice(keep);
      if (excess.length === 0) return revoked;
      for (const { id } of excess) {
        if (attempted.has(id)) throw new Error(`Transferred grant ${id} is still unexpired after its revocation`);
        attempted.add(id);
        if (await grants.revokeGrant(tenantId, id, at)) revoked += 1;
      }
    }
  },
});

export const createMemberSubscriptionRepository = (db: Db): MemberSubscriptionRepository => {
  const toRow = (tenantId: string, subscription: MemberSubscription) => ({
    mode: subscription.mode,
    id: subscription.id,
    tenantId,
    memberId: subscription.memberId,
    productId: subscription.productId,
    priceId: subscription.priceId,
    provider: subscription.provider,
    providerSubscriptionId: subscription.providerSubscriptionId,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    couponId: subscription.couponId,
    couponDiscountCents: subscription.couponDiscountCents,
    couponRecurringDuration: subscription.couponRecurringDuration,
    createdAt: subscription.createdAt,
    updatedAt: subscription.updatedAt,
  });

  return {
    findById: async (tenantId, id) => {
      const rows = await db
        .select()
        .from(memberSubscriptions)
        .where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.id, id)))
        .limit(1);
      const row = rows[0];
      return row ? parseSubscription(row) : null;
    },
    findByProviderSubscriptionId: async (tenantId, providerSubscriptionId) => {
      const rows = await db
        .select()
        .from(memberSubscriptions)
        .where(
          and(
            eq(memberSubscriptions.tenantId, tenantId),
            eq(memberSubscriptions.providerSubscriptionId, providerSubscriptionId),
          ),
        )
        .limit(1);
      const row = rows[0];
      return row ? parseSubscription(row) : null;
    },
    listKnownProviderSubscriptionIds: async (tenantId, providerSubscriptionIds) => {
      if (providerSubscriptionIds.length === 0) return [];
      const rows = await db
        .select({ providerSubscriptionId: memberSubscriptions.providerSubscriptionId })
        .from(memberSubscriptions)
        .where(
          and(
            eq(memberSubscriptions.tenantId, tenantId),
            inArray(memberSubscriptions.providerSubscriptionId, [...providerSubscriptionIds]),
          ),
        );
      return rows.flatMap((row) => (row.providerSubscriptionId === null ? [] : [row.providerSubscriptionId]));
    },
    listForMember: async (tenantId, memberId) =>
      (
        await db
          .select()
          .from(memberSubscriptions)
          .where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.memberId, memberId)))
          .orderBy(asc(memberSubscriptions.createdAt))
      ).map(parseSubscription),
    create: async (tenantId, subscription) => db.transaction(async (tx) => {
      const [row] = await tx.insert(memberSubscriptions).values(toRow(tenantId, subscription)).returning();
      if (row === undefined) return;
      await appendMemberEvent(tx, memberEventSchema.parse({
        id: `subscription-change:${row.id}:${row.updatedAt}:${row.status}:${row.currentPeriodEnd}`,
        tenantId,
        memberId: row.memberId,
        type: 'subscription-change',
        payload: {
          subscriptionId: row.id,
          productId: row.productId,
          status: row.status,
          currentPeriodEnd: row.currentPeriodEnd,
          cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          provider: row.provider,
        },
        occurredAt: row.updatedAt,
      }));
    }),
    update: async (tenantId, subscription, changeId) => db.transaction(async (tx) => {
      const changeSuffix = changeId === undefined ? '' : `:${changeId}`;
      const rows = await tx
        .update(memberSubscriptions)
        .set({
          priceId: subscription.priceId,
          status: subscription.status,
          currentPeriodEnd: subscription.currentPeriodEnd,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          providerSubscriptionId: subscription.providerSubscriptionId,
          updatedAt: subscription.updatedAt,
        })
        .where(and(eq(memberSubscriptions.tenantId, tenantId), eq(memberSubscriptions.id, subscription.id)))
        .returning();
      const row = rows[0];
      if (row === undefined) return null;
      await appendMemberEvent(tx, memberEventSchema.parse({
        id: `subscription-change:${row.id}:${row.updatedAt}:${row.status}:${row.currentPeriodEnd}${changeSuffix}`,
        tenantId,
        memberId: row.memberId,
        type: 'subscription-change',
        payload: {
          subscriptionId: row.id,
          productId: row.productId,
          status: row.status,
          currentPeriodEnd: row.currentPeriodEnd,
          cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          provider: row.provider,
        },
        occurredAt: row.updatedAt,
      }));
      return parseSubscription(row);
    }),
    countActive: async (tenantId, now) => {
      const graceCutoff = new Date(
        Date.parse(now) - SUBSCRIPTION_GRACE_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString();
      const rows = await db
        .select({ value: sql<number>`count(*)::int` })
        .from(memberSubscriptions)
        .where(
          and(
            eq(memberSubscriptions.tenantId, tenantId),
            eq(memberSubscriptions.mode, 'live'),
            inArray(memberSubscriptions.status, ['active', 'past_due']),
            sql`${memberSubscriptions.currentPeriodEnd}::timestamptz >= ${graceCutoff}::timestamptz`,
          ),
        );
      return rows[0]?.value ?? 0;
    },
  };
};

export const createTenantApiKeyRepository = (db: Db): TenantApiKeyRepository => ({
  listByTenant: async (tenantId) =>
    (
      await db
        .select()
        .from(tenantApiKeys)
        .where(eq(tenantApiKeys.tenantId, tenantId))
        .orderBy(asc(tenantApiKeys.createdAt))
    ).map(parseApiKey),
  create: async (tenantId, apiKey) => db.transaction(async (tx) => {
    const [workspace] = await tx.select({ id: tenants.id }).from(tenants)
      .where(eq(tenants.id, tenantId)).for('no key update');
    if (workspace === undefined) throw new Error('Workspace not found');
    const active = await tx.select({ expiresAt: tenantApiKeys.expiresAt }).from(tenantApiKeys).where(and(
      eq(tenantApiKeys.tenantId, tenantId), eq(tenantApiKeys.name, apiKey.name), isNull(tenantApiKeys.revokedAt),
    ));
    if (active.some((key) => key.expiresAt === null || Date.parse(key.expiresAt) > Date.parse(apiKey.createdAt))) return false;
    await tx.insert(tenantApiKeys).values({
      id: apiKey.id,
      tenantId,
      name: apiKey.name,
      keyHash: apiKey.keyHash,
      scopes: apiKey.scopes,
      createdAt: apiKey.createdAt,
      expiresAt: apiKey.expiresAt,
      revokedAt: apiKey.revokedAt,
    });
    return true;
  }, { isolationLevel: 'read committed' }),
  findActiveByHash: async (tenantId, keyHash) => {
    const rows = await db
      .select()
      .from(tenantApiKeys)
      .where(
        and(
          eq(tenantApiKeys.tenantId, tenantId),
          eq(tenantApiKeys.keyHash, keyHash),
          sql`${tenantApiKeys.revokedAt} is null`,
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? parseApiKey(row) : null;
  },
  revoke: async (tenantId, id, revokedAt) => {
    const rows = await db
      .update(tenantApiKeys)
      .set({ revokedAt })
      .where(
        and(
          eq(tenantApiKeys.tenantId, tenantId),
          eq(tenantApiKeys.id, id),
          sql`${tenantApiKeys.revokedAt} is null`,
        ),
      )
      .returning();
    const row = rows[0];
    return row ? parseApiKey(row) : null;
  },
});

export const createApiKeyRateLimitRepository = (db: Db): ApiKeyRateLimitRepository => ({
  claim: async (tenantId, input) => {
    const cost = input.cost ?? 1;
    if (cost > input.limit) return false;
    const [owned] = await db.select({ id: tenantApiKeys.id }).from(tenantApiKeys).where(and(
      eq(tenantApiKeys.tenantId, tenantId),
      eq(tenantApiKeys.id, input.apiKeyId),
    )).limit(1);
    if (owned === undefined) return false;
    const [row] = await db.insert(apiKeyRateLimitBuckets).values({
      apiKeyId: input.apiKeyId,
      period: input.period,
      windowStartedAt: input.windowStartedAt,
      count: cost,
    }).onConflictDoUpdate({
      target: [apiKeyRateLimitBuckets.apiKeyId, apiKeyRateLimitBuckets.period],
      set: {
        windowStartedAt: input.windowStartedAt,
        count: sql`case when ${apiKeyRateLimitBuckets.windowStartedAt} = ${input.windowStartedAt}::timestamptz then ${apiKeyRateLimitBuckets.count} + ${cost} else ${cost} end`,
      },
      setWhere: or(
        ne(apiKeyRateLimitBuckets.windowStartedAt, input.windowStartedAt),
        sql`${apiKeyRateLimitBuckets.count} + ${cost} <= ${input.limit}`,
      ) ?? sql`false`,
    }).returning({ count: apiKeyRateLimitBuckets.count });
    return row !== undefined;
  },
  release: async (tenantId, input) => {
    const cost = input.cost ?? 1;
    const [owned] = await db.select({ id: tenantApiKeys.id }).from(tenantApiKeys).where(and(
      eq(tenantApiKeys.tenantId, tenantId),
      eq(tenantApiKeys.id, input.apiKeyId),
    )).limit(1);
    if (owned === undefined) return;
    await db
      .update(apiKeyRateLimitBuckets)
      .set({ count: sql`greatest(0, ${apiKeyRateLimitBuckets.count} - ${cost})` })
      .where(and(
        eq(apiKeyRateLimitBuckets.apiKeyId, input.apiKeyId),
        eq(apiKeyRateLimitBuckets.period, input.period),
        eq(apiKeyRateLimitBuckets.windowStartedAt, input.windowStartedAt),
      ));
  },
});

export const createCertificateAdmissionDirectory = (db: Db): CertificateAdmissionDirectory => ({
  readSnapshot: async () => {
    const rows = await db.select({ kind: sql<string>`'workspace'`, name: tenants.slug }).from(tenants)
      .unionAll(db.select({ kind: sql<string>`'domain'`, name: tenantDomains.domain }).from(tenantDomains)
        .where(eq(tenantDomains.verified, true)));
    const workspaceSlugs: string[] = [];
    const verifiedDomains: string[] = [];
    for (const raw of rows) {
      const row = certificateAdmissionNameSchema.parse(raw);
      (row.kind === 'workspace' ? workspaceSlugs : verifiedDomains).push(row.name);
    }
    return { workspaceSlugs, verifiedDomains };
  },
});

export const createPublicRateLimitRepository = (db: Db): PublicRateLimitRepository & PublicRateLimitReader => ({
  hasCapacity: async (input) => {
    const [row] = await db.select({ count: rateLimitBuckets.count }).from(rateLimitBuckets).where(and(
      eq(rateLimitBuckets.scope, input.scope), eq(rateLimitBuckets.key, input.key),
      gte(rateLimitBuckets.windowStartedAt, input.windowStartedAt),
    ));
    return (row?.count ?? 0) < input.limit;
  },
  claim: async (input) => {
    const [row] = await db.insert(rateLimitBuckets).values({
      scope: input.scope,
      key: input.key,
      windowStartedAt: input.windowStartedAt,
      expiresAt: input.expiresAt,
      count: 1,
    }).onConflictDoUpdate({
      target: [rateLimitBuckets.scope, rateLimitBuckets.key],
      set: {
        windowStartedAt: sql`greatest(${rateLimitBuckets.windowStartedAt}, ${input.windowStartedAt}::timestamptz)`,
        expiresAt: sql`case when ${rateLimitBuckets.windowStartedAt} < ${input.windowStartedAt}::timestamptz then ${input.expiresAt}::timestamptz else ${rateLimitBuckets.expiresAt} end`,
        count: sql`case when ${rateLimitBuckets.windowStartedAt} >= ${input.windowStartedAt}::timestamptz then ${rateLimitBuckets.count} + 1 else 1 end`,
      },
      setWhere: or(
        lt(rateLimitBuckets.windowStartedAt, input.windowStartedAt),
        sql`${rateLimitBuckets.count} + 1 <= ${input.limit}`,
      ) ?? sql`false`,
    }).returning({ count: rateLimitBuckets.count });
    return row !== undefined;
  },
  purgeExpired: async (before) => {
    const purged = await db
      .delete(rateLimitBuckets)
      .where(sql`${rateLimitBuckets.expiresAt} <= ${before}::timestamptz`)
      .returning({ key: rateLimitBuckets.key });
    return purged.length;
  },
});

const WORKSPACE_ROW_CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  ...SES_CREDENTIAL_KEYS,
  'stripe.restrictedKey', 'stripe.webhookSecret', 'stripe.webhookEndpointId',
  'stripe.testRestrictedKey', 'stripe.testWebhookSecret', 'stripe.testWebhookEndpointId',
]);

// A payment source switch and an SES quota refresh lock the workspace row before they compare these rows, so a credential
// write or deletion either commits before that comparison or waits until the switch or the refresh has committed.
const shareWorkspaceRow = async (tx: Db, tenantId: string): Promise<void> => {
  await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('share');
};

export const createTenantSecretRepository = (db: Db): TenantSecretRepository => ({
  listByTenant: async (tenantId) =>
    (
      await db
        .select()
        .from(tenantSecrets)
        .where(eq(tenantSecrets.tenantId, tenantId))
        .orderBy(asc(tenantSecrets.key))
    ).map(parseSecret),
  findByKey: async (tenantId, key) => {
    const rows = await db
      .select()
      .from(tenantSecrets)
      .where(and(eq(tenantSecrets.tenantId, tenantId), eq(tenantSecrets.key, key)))
      .limit(1);
    const row = rows[0];
    return row ? parseSecret(row) : null;
  },
  upsert: async (tenantId, secret) => {
    const write = async (executor: Db) => {
      const rows = await executor
        .insert(tenantSecrets)
        .values({
          id: secret.id,
          tenantId,
          key: secret.key,
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.authTag,
          maskedPreview: secret.maskedPreview,
          updatedAt: secret.updatedAt,
        })
        .onConflictDoUpdate({
          target: [tenantSecrets.tenantId, tenantSecrets.key],
          set: {
            ciphertext: secret.ciphertext,
            iv: secret.iv,
            authTag: secret.authTag,
            maskedPreview: secret.maskedPreview,
            updatedAt: secret.updatedAt,
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('tenant_secrets upsert returned no row');
      return parseSecret(row);
    };
    if (!WORKSPACE_ROW_CREDENTIAL_KEYS.has(secret.key)) return write(db);
    return db.transaction(async (tx) => {
      await shareWorkspaceRow(tx, tenantId);
      return write(tx);
    }, { isolationLevel: 'read committed' });
  },
  upsertMany: async (tenantId, secrets, options) => {
    if (secrets.length === 0) return [];
    const removed = options?.remove ?? [];
    const needsWorkspaceLock = [...secrets.map((secret) => secret.key), ...removed].some((key) => WORKSPACE_ROW_CREDENTIAL_KEYS.has(key));
    return db.transaction(async (tx) => {
      if (needsWorkspaceLock) await shareWorkspaceRow(tx, tenantId);
      if (removed.length > 0) {
        await tx.delete(tenantSecrets).where(and(eq(tenantSecrets.tenantId, tenantId), inArray(tenantSecrets.key, [...removed])));
      }
      const rows = await tx
        .insert(tenantSecrets)
        .values(secrets.map((secret) => ({
          id: secret.id,
          tenantId,
          key: secret.key,
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.authTag,
          maskedPreview: secret.maskedPreview,
          updatedAt: secret.updatedAt,
        })))
        .onConflictDoUpdate({
          target: [tenantSecrets.tenantId, tenantSecrets.key],
          set: {
            ciphertext: sql`excluded.ciphertext`,
            iv: sql`excluded.iv`,
            authTag: sql`excluded.auth_tag`,
            maskedPreview: sql`excluded.masked_preview`,
            updatedAt: sql`excluded.updated_at`,
          },
        })
        .returning();
      return rows.map(parseSecret);
    }, needsWorkspaceLock ? { isolationLevel: 'read committed' } : undefined);
  },
  delete: async (tenantId, key) => {
    const remove = async (executor: Db) => (await executor
      .delete(tenantSecrets)
      .where(and(eq(tenantSecrets.tenantId, tenantId), eq(tenantSecrets.key, key)))
      .returning({ id: tenantSecrets.id })).length > 0;
    if (!WORKSPACE_ROW_CREDENTIAL_KEYS.has(key)) return remove(db);
    return db.transaction(async (tx) => {
      await shareWorkspaceRow(tx, tenantId);
      return remove(tx);
    }, { isolationLevel: 'read committed' });
  },
});

export const createTenantSecretScan = (db: Db): TenantSecretScanPort => ({
  listAll: async () =>
    (
      await db
        .select()
        .from(tenantSecrets)
        .orderBy(asc(tenantSecrets.tenantId), asc(tenantSecrets.key))
    ).map(parseSecret),
  deleteById: async (id) => db.transaction(async (tx) => {
    const [stored] = await tx.select({ tenantId: tenantSecrets.tenantId, key: tenantSecrets.key }).from(tenantSecrets).where(eq(tenantSecrets.id, id));
    if (stored !== undefined && WORKSPACE_ROW_CREDENTIAL_KEYS.has(stored.key)) await shareWorkspaceRow(tx, stored.tenantId);
    const rows = await tx
      .delete(tenantSecrets)
      .where(eq(tenantSecrets.id, id))
      .returning({ id: tenantSecrets.id });
    return rows.length > 0;
  }, { isolationLevel: 'read committed' }),
});

export const createProcessedPaymentEventRepository = (db: Db): ProcessedPaymentEventRepository => {
  const settledOutcome = async (
    where: ReturnType<typeof and>,
  ): Promise<Exclude<PaymentEventClaim, 'claimed'>> => {
    const rows = await db
      .select({ status: processedPaymentEvents.status })
      .from(processedPaymentEvents)
      .where(where)
      .limit(1);
    return rows[0]?.status === 'processed' ? 'processed' : 'in_progress';
  };

  return {
    claim: async (tenantId, event, lease) => {
      try {
        const rows = await db.transaction((tx) => tx
          .insert(processedPaymentEvents)
          .values({
            ...event,
            tenantId,
            status: 'processing',
            workerId: lease.workerId,
            claimedAt: lease.now,
            leaseExpiresAt: lease.leaseExpiresAt,
          })
          .onConflictDoUpdate({
            target: [processedPaymentEvents.tenantId, processedPaymentEvents.id],
            set: {
              status: 'processing',
              workerId: lease.workerId,
              claimedAt: lease.now,
              leaseExpiresAt: lease.leaseExpiresAt,
            },
            setWhere: sql`${processedPaymentEvents.tenantId} = ${tenantId}
              and ${processedPaymentEvents.status} = 'processing'
              and ${processedPaymentEvents.leaseExpiresAt} <= ${lease.now}`,
          })
          .returning({ id: processedPaymentEvents.id }));
        if (rows.length > 0) return 'claimed';
        return await settledOutcome(and(
          eq(processedPaymentEvents.tenantId, tenantId),
          eq(processedPaymentEvents.id, event.id),
        ));
      } catch (cause) {
        if (!uniqueViolation(cause)) throw cause;
        return await settledOutcome(and(
          eq(processedPaymentEvents.tenantId, tenantId),
          eq(processedPaymentEvents.objectId, event.objectId),
          eq(processedPaymentEvents.type, event.type),
        ));
      }
    },
    finalize: (tenantId, eventId, workerId, now) => db.transaction(async (tx) => {
      const claim = and(
        eq(processedPaymentEvents.tenantId, tenantId),
        eq(processedPaymentEvents.id, eventId),
        eq(processedPaymentEvents.workerId, workerId),
        eq(processedPaymentEvents.status, 'processing'),
      );
      const [locked] = await tx.select({ id: processedPaymentEvents.id }).from(processedPaymentEvents).where(claim).for('update');
      if (locked === undefined) throw new Error('Payment event claim is no longer held');
      const finalizedAt = now();
      const [finalized] = await tx
        .update(processedPaymentEvents)
        .set({
          status: 'processed',
          processedAt: finalizedAt,
          workerId: null,
          claimedAt: null,
          leaseExpiresAt: null,
        })
        .where(and(claim, gt(processedPaymentEvents.leaseExpiresAt, finalizedAt)))
        .returning({ id: processedPaymentEvents.id });
      if (finalized === undefined) throw new Error('Payment event claim is no longer held');
    }, { isolationLevel: 'read committed' }),
    release: async (tenantId, eventId, workerId) => {
      await db
        .delete(processedPaymentEvents)
        .where(and(
          eq(processedPaymentEvents.tenantId, tenantId),
          eq(processedPaymentEvents.id, eventId),
          eq(processedPaymentEvents.workerId, workerId),
        ));
    },
  };
};

export const createPurchaseRepository = (db: Db): PurchaseRepository => ({
  createMemberGrant: async (input) =>
    db.transaction(async (tx) => {
      await tx
        .insert(members)
        .values({
          id: input.memberId,
          tenantId: input.tenantId,
          userId: input.userId,
          email: input.email,
          displayName: null,
          tags: [],
          marketingConsents: {},
          externalCustomerIds: {},
          createdAt: input.createdAt,
        })
        .onConflictDoNothing({ target: [members.tenantId, members.userId] });

      const memberRows = await tx
        .select()
        .from(members)
        .where(and(eq(members.tenantId, input.tenantId), eq(members.userId, input.userId)))
        .limit(1);
      const member = memberRows[0];
      if (!member) throw new Error('Member create/read failed inside purchase transaction');

      await reclaimGrantRowForMode(tx, input.tenantId, member.id, input.productId, 'live');

      const grantRows = await tx
        .insert(productGrants)
        .values({
          id: input.grantId,
          tenantId: input.tenantId,
          memberId: member.id,
          productId: input.productId,
          source: 'simulated',
          startsAt: input.createdAt,
          expiresAt: null,
          legacyId: null,
          createdAt: input.createdAt,
        })
        .onConflictDoNothing({
          target: [productGrants.tenantId, productGrants.memberId, productGrants.productId, productGrants.mode],
        })
        .returning();

      const grant = grantRows[0];
      if (grant !== undefined) {
        await appendGrantMemberEvent(tx, {
          tenantId: input.tenantId,
          memberId: grant.memberId,
          type: 'grant',
          payload: {
            grantId: grant.id,
            productId: grant.productId,
            source: grant.source,
            startsAt: grant.startsAt,
            expiresAt: grant.expiresAt,
          },
          occurredAt: grant.createdAt,
        }, grant.eventRevision);
      }

      return { member, grantCreated: grantRows.length > 0 };
    }, { isolationLevel: 'read committed' }),
});

export const createDevMagicLinkReader = (db: Db): DevMagicLinkReader => ({
  findByEmail: async (email) => {
    const rows = await db
      .select({ email: devMagicLinks.email, url: devMagicLinks.url, token: devMagicLinks.token })
      .from(devMagicLinks)
      .where(eq(devMagicLinks.email, email))
      .limit(1);
    return rows[0] ?? null;
  },
});

export const createDevEmailReader = (db: Db): DevEmailReader => ({
  findByRecipient: async (to) => {
    const rows = await db.select().from(devEmails).where(eq(devEmails.to, to)).limit(1);
    return rows[0] ?? null;
  },
});

export const createDevSinkPurge = (db: Db): DevSinkPurge => ({
  purge: async () => {
    const [magicLinks, emails] = await Promise.all([
      db.delete(devMagicLinks).returning({ email: devMagicLinks.email }),
      db.delete(devEmails).returning({ to: devEmails.to }),
    ]);
    return { magicLinks: magicLinks.length, emails: emails.length };
  },
});

type TenantDomainRow = typeof tenantDomains.$inferSelect;

/** Postgres hands back `2026-09-04 10:15:00+00`; every contract schema expects ISO-8601. */
const toIsoTimestamp = (value: string): string => new Date(value).toISOString();

const toNullableIsoTimestamp = (value: string | null): string | null =>
  value === null ? null : toIsoTimestamp(value);

const toTenantDomain = (row: TenantDomainRow): TenantDomain => ({
  id: row.id,
  tenantId: row.tenantId,
  domain: row.domain,
  kind: row.kind,
  verified: row.verified,
  provider: row.provider,
  verification: dnsRecordSchema.array().catch([]).parse(row.verification),
  records: domainDnsRecordSchema.array().catch([]).parse(row.records),
  providerVerified: row.providerVerified,
  ownershipToken: row.ownershipToken,
  ownershipVerifiedAt: toNullableIsoTimestamp(row.ownershipVerifiedAt),
  routingVerifiedAt: toNullableIsoTimestamp(row.routingVerifiedAt),
  createdAt: toIsoTimestamp(row.createdAt),
  verifiedAt: toNullableIsoTimestamp(row.verifiedAt),
  lastCheckedAt: toNullableIsoTimestamp(row.lastCheckedAt),
  lastError: row.lastError,
});

const mergedRecordsSql = (records: TenantDomain['records']) => sql`(
  select coalesce(jsonb_agg(record order by first_seen), '[]'::jsonb)
  from (
    select record, min(position) as first_seen
    from jsonb_array_elements(${tenantDomains.records} || ${JSON.stringify(records)}::jsonb)
      with ordinality as entries(record, position)
    group by record
  ) retained
)`;

const domainWriteCondition = (expected: Parameters<TenantDomainRepository['patch']>[3]) =>
  expected === undefined ? ne(tenantDomains.provider, 'dns') : and(
    eq(tenantDomains.provider, expected.provider),
    eq(tenantDomains.ownershipToken, expected.ownershipToken),
    eq(tenantDomains.verified, false),
  );

const tenantDomainColumns = () => ({ ...getTableColumns(tenantDomains), ownershipVerifiedAt: domainOwnershipVerifiedAt });

export const createTenantDomainRepository = (db: Db): TenantDomainRepository => ({
  withHostLock: (domain, operation, commit) => withIndependentConnection(db, async (connection) => {
    const rollback = new Error('Domain operation did not commit');
    let rejected: { value: Awaited<ReturnType<typeof operation>> } | undefined;
    try {
      return await connection.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${domain}, 900))`);
        const result = await operation(createTenantDomainRepository(tx), createTenantDomainEventRepository(tx));
        if (commit !== undefined && !commit(result)) {
          rejected = { value: result };
          throw rollback;
        }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (cause === rollback && rejected !== undefined) return rejected.value;
      throw cause;
    }
  }),
  findByDomain: async (domain) => {
    const rows = await db
      .select(tenantDomainColumns())
      .from(tenantDomains)
      .where(and(eq(tenantDomains.domain, domain), eq(tenantDomains.verified, true)))
      .limit(1);
    return rows[0] === undefined ? null : toTenantDomain(rows[0]);
  },
  findAnyByDomain: async (domain) => {
    const rows = await db
      .select(tenantDomainColumns())
      .from(tenantDomains)
      .where(eq(tenantDomains.domain, domain))
      .limit(1);
    return rows[0] === undefined ? null : toTenantDomain(rows[0]);
  },
  listVerifiedDomains: async () =>
    (await db.select().from(tenantDomains).where(eq(tenantDomains.verified, true)))
      .map(toTenantDomain),
  listByTenant: async (tenantId) =>
    (await db
      .select(tenantDomainColumns())
      .from(tenantDomains)
      .where(eq(tenantDomains.tenantId, tenantId))
      .orderBy(tenantDomains.domain)).map(toTenantDomain),
  insert: async (tenantId, domain, expiry) => db.transaction(async (tx) => {
    if (expiry !== undefined) {
      const [previous] = await tx.select({ id: tenantDomains.id, tenantId: tenantDomains.tenantId }).from(tenantDomains)
        .where(eq(tenantDomains.domain, domain.domain));
      if (previous !== undefined) await expirePendingDomain(tx, previous.tenantId, previous.id, expiry);
    }
    const rows = await tx
      .insert(tenantDomains)
      .values({ ...domain, tenantId })
      .onConflictDoNothing({ target: tenantDomains.domain })
      .returning();
    return rows[0] === undefined ? null : toTenantDomain(rows[0]);
  }, { isolationLevel: 'read committed' }),
  expirePending: (tenantId, id, change) => db.transaction(
    (tx) => expirePendingDomain(tx, tenantId, id, change), { isolationLevel: 'read committed' }),
  listExpiredPending: async (at, limit) => (await db.select(tenantDomainColumns()).from(tenantDomains)
    .where(expiredPendingDomainCondition(at)).orderBy(sql`${tenantDomains.lastCheckedAt} asc nulls first`, tenantDomains.createdAt, tenantDomains.id).limit(limit)).map(toTenantDomain),
  listExpiredDomains: async (tenantId, limit) => {
    const rows = await db.select({ domain: tenantDomainEvents.domain, at: sql<string>`max(${tenantDomainEvents.at})`.as('at') })
      .from(tenantDomainEvents).where(and(eq(tenantDomainEvents.tenantId, tenantId),
        eq(tenantDomainEvents.kind, 'domain_removed'), eq(tenantDomainEvents.detail, 'pending_expired'),
        sql`not exists (select 1 from tenant_domain_events later
          where later.tenant_id = tenant_domain_events.tenant_id and later.domain = tenant_domain_events.domain
            and (later.at > tenant_domain_events.at or (later.at = tenant_domain_events.at and later.id <> tenant_domain_events.id)))`))
      .groupBy(tenantDomainEvents.domain).orderBy(sql`max(${tenantDomainEvents.at}) desc`, tenantDomainEvents.domain).limit(limit);
    return rows.map(({ domain }) => domain);
  },
  patch: async (tenantId, id, { records, ownershipVerifiedAt, ...patch }, expected) => db.transaction(async (tx) => {
    const rows = await tx
      .update(tenantDomains)
      .set({
        ...patch,
        ownershipVerifiedAt: sql`coalesce(${tenantDomains.ownershipVerifiedAt},
          case when ${tenantDomains.providerVerified} then coalesce(${tenantDomains.lastCheckedAt}, ${tenantDomains.createdAt}) end,
          ${ownershipVerifiedAt ?? null}::timestamptz)`,
        ...(records === undefined || expected !== undefined ? {} : { records: mergedRecordsSql(records) }),
      })
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id), domainWriteCondition(expected)))
      .returning();
    if (rows[0] !== undefined) await recordDomainOwnership(tx, rows[0]);
    return rows[0] === undefined ? null : toTenantDomain(rows[0]);
  }, { isolationLevel: 'read committed' }),
  markVerified: async (tenantId, id, { records, ...patch }, event, expected) => db.transaction(async (tx) => {
    if (!await lockSurfaceWorkspace(tx, tenantId)) return null;
    const rows = await tx
      .update(tenantDomains)
      .set({ ...patch, verified: true,
        ownershipVerifiedAt: sql`coalesce(${tenantDomains.ownershipVerifiedAt},
          case when ${tenantDomains.providerVerified} then coalesce(${tenantDomains.lastCheckedAt}, ${tenantDomains.createdAt}) end,
          ${patch.ownershipVerifiedAt ?? null}::timestamptz)`,
        ...(expected === undefined ? { records: mergedRecordsSql(records) } : {}) })
      .where(and(
        eq(tenantDomains.tenantId, tenantId),
        eq(tenantDomains.id, id),
        eq(tenantDomains.verified, false),
        domainWriteCondition(expected),
      ))
      .returning();
    const row = rows[0];
    if (row === undefined) return null;
    await tx.insert(tenantDomainEvents).values({
      ...event, tenantId, domain: row.domain, kind: 'domain_verified', detail: null, at: patch.verifiedAt,
    });
    await reconcileSurfaceAssignments(
      tx,
      tenantId,
      (current, domains) => assignmentsAfterVerification(tenantId, current, domains, row.id),
      { id: event.id, actorUserId: event.actorUserId, at: patch.verifiedAt },
    );
    return toTenantDomain(row);
  }, { isolationLevel: 'read committed' }),
  remove: async (tenantId, id, change) => db.transaction(async (tx) => {
    if (!await lockSurfaceWorkspace(tx, tenantId)) return false;
    await reconcileSurfaceAssignments(
      tx,
      tenantId,
      (current, domains) => assignmentsAfterRemoval(tenantId, current, domains, id),
      change ?? { id: crypto.randomUUID(), actorUserId: null, at: new Date().toISOString() },
    );
    const rows = await tx
      .delete(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.id, id)))
      .returning({ id: tenantDomains.id });
    return rows.length > 0;
  }, { isolationLevel: 'read committed' }),
  listOldestPendingPerTenant: async (limit, providers, at) => {
    const ranked = db
      .select({
        id: tenantDomains.id,
        rank: sql<number>`row_number() over (partition by ${tenantDomains.tenantId} order by ${tenantDomains.lastCheckedAt} asc nulls first, ${tenantDomains.createdAt} asc)`.as('rank'),
      })
      .from(tenantDomains)
      .where(and(
        eq(tenantDomains.kind, 'custom'),
        eq(tenantDomains.verified, false),
        providers === undefined ? undefined : inArray(tenantDomains.provider, providers),
        at === undefined ? undefined : sql`not (${expiredPendingDomainCondition(at)})`,
      ))
      .as('ranked');
    const rows = await db
      .select({ domain: tenantDomainColumns() })
      .from(tenantDomains)
      .innerJoin(ranked, eq(ranked.id, tenantDomains.id))
      .where(eq(ranked.rank, 1))
      .orderBy(
        sql`${tenantDomains.lastCheckedAt} asc nulls first`,
        asc(tenantDomains.createdAt),
      )
      .limit(limit);
    return rows.map((row) => toTenantDomain(row.domain));
  },
});

export const createTenantDomainEventRepository = (db: Db): TenantDomainEventRepository => ({
  append: async (tenantId, event) => {
    await db.insert(tenantDomainEvents).values({ ...event, tenantId });
  },
});

// Organization links stay out of tenant reads until the organization layer exposes them deliberately.
const tenantColumnsWithoutOrganization = (): Omit<typeof tenants._.columns, 'organizationId'> => {
  const columns = { ...getTableColumns(tenants) };
  Reflect.deleteProperty(columns, 'organizationId');
  return columns;
};

const storedCrossBorderVat = (value: unknown): CrossBorderVatSettings | null => {
  const parsed = crossBorderVatSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const tenantSettingsColumns = (changes: TenantSettingsPatch) => ({
  name: changes.name,
  defaultLanguage: changes.defaultLanguage,
  socialLinks: changes.socialLinks,
  billingPortalUrl: changes.billingPortalUrl,
  bunnyStreamLibraryId: changes.bunnyStreamLibraryId,
  bunnyStreamCdnHostname: changes.bunnyStreamCdnHostname,
  logoUrl: changes.logoUrl,
  logoDarkUrl: changes.logoDarkUrl,
  signInNotice: changes.signInNotice,
  analyticsTagId: changes.analyticsTagId,
  analyticsMetaPixelId: changes.analyticsMetaPixelId,
  analyticsMetaCapiEnabled: changes.analyticsMetaCapiEnabled,
  analyticsMetaCapiTestEventCode: changes.analyticsMetaCapiTestEventCode,
  analyticsMetaCapiConsentHeading: changes.analyticsMetaCapiConsentHeading,
  analyticsMetaCapiConsentBody: changes.analyticsMetaCapiConsentBody,
  analyticsMetaCapiConsentAcceptLabel: changes.analyticsMetaCapiConsentAcceptLabel,
  analyticsMetaCapiConsentDeclineLabel: changes.analyticsMetaCapiConsentDeclineLabel,
  analyticsConsentCookieName: changes.analyticsConsentCookieName,
  analyticsConsentCookieValue: changes.analyticsConsentCookieValue,
  analyticsLoadWithoutConsent: changes.analyticsLoadWithoutConsent,
  checkoutAppearance: changes.checkoutAppearance,
  shippingRates: changes.shippingRates,
  inpostGeowidgetToken: changes.inpostGeowidgetToken,
  checkoutReturnOrigins: changes.checkoutReturnOrigins,
  storefrontMode: changes.storefront?.mode,
  storefrontExternalOrigin: changes.storefront?.externalOrigin,
  accentColor: changes.accentColor,
  accentLight: changes.accentLight,
  faviconUrl: changes.faviconUrl,
  ogTitle: changes.ogTitle,
  ogDescription: changes.ogDescription,
  ogImageUrl: changes.ogImageUrl,
  supportEmail: changes.supportEmail,
  supportUrl: changes.supportUrl,
  termsUrl: changes.termsUrl,
  privacyUrl: changes.privacyUrl,
  defaultHomeSpaceId: changes.defaultHomeSpaceId,
  directMessagesEnabled: changes.directMessagesEnabled,
  videoAutoplayDefault: changes.videoAutoplayDefault,
  memberVideoAutoplayOverride: changes.memberVideoAutoplayOverride,
  autoIssueInvoices: changes.autoIssueInvoices,
  autoIssueInvoiceScope: changes.autoIssueInvoiceScope,
  ksefSubmissionMode: changes.ksefSubmissionMode,
  invoiceVatRatePercent: changes.invoiceVatRatePercent,
  invoiceVatMode: changes.invoiceVatMode ?? undefined,
  invoiceExemptionBasisKind: changes.invoiceExemptionBasisKind,
  invoiceExemptionBasis: changes.invoiceExemptionBasis,
  invoicingProvider: changes.invoicingProvider,
  invoiceSellerName: changes.invoiceSellerName,
  invoiceSellerAddress: changes.invoiceSellerAddress,
  crossBorderVat: changes.crossBorderVat,
});

export const createTenantRepository = (
  db: Db,
  options: { onMultipleTenants?(): void } = {},
): TenantRepository => ({
  findById: async (tenantId) => {
    const rows = await db.select(tenantColumnsWithoutOrganization()).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0] ?? null;
  },
  findBySlug: async (slug) => {
    const rows = await db.select(tenantColumnsWithoutOrganization()).from(tenants).where(eq(tenants.slug, slug)).limit(1);
    return rows[0] ?? null;
  },
  findSole: async () => {
    const rows = await db.select(tenantColumnsWithoutOrganization()).from(tenants).limit(2);
    if (rows.length > 1) options.onMultipleTenants?.();
    return rows.length === 1 ? rows[0] ?? null : null;
  },
  findSettings: async (tenantId) => {
    const rows = await db
      .select({
        name: tenants.name,
        defaultLanguage: tenants.defaultLanguage,
        socialLinks: tenants.socialLinks,
        billingPortalUrl: tenants.billingPortalUrl,
        bunnyStreamLibraryId: tenants.bunnyStreamLibraryId,
        bunnyStreamCdnHostname: tenants.bunnyStreamCdnHostname,
        logoUrl: tenants.logoUrl,
        logoDarkUrl: tenants.logoDarkUrl,
        signInNotice: tenants.signInNotice,
        analyticsTagId: tenants.analyticsTagId,
        analyticsMetaPixelId: tenants.analyticsMetaPixelId,
        analyticsMetaCapiEnabled: tenants.analyticsMetaCapiEnabled,
        analyticsMetaCapiTestEventCode: tenants.analyticsMetaCapiTestEventCode,
        analyticsMetaCapiConsentHeading: tenants.analyticsMetaCapiConsentHeading,
        analyticsMetaCapiConsentBody: tenants.analyticsMetaCapiConsentBody,
        analyticsMetaCapiConsentAcceptLabel: tenants.analyticsMetaCapiConsentAcceptLabel,
        analyticsMetaCapiConsentDeclineLabel: tenants.analyticsMetaCapiConsentDeclineLabel,
        analyticsConsentCookieName: tenants.analyticsConsentCookieName,
        analyticsConsentCookieValue: tenants.analyticsConsentCookieValue,
        analyticsLoadWithoutConsent: tenants.analyticsLoadWithoutConsent,
        checkoutAppearance: tenants.checkoutAppearance,
        shippingRates: tenants.shippingRates,
        inpostGeowidgetToken: tenants.inpostGeowidgetToken,
        checkoutReturnOrigins: tenants.checkoutReturnOrigins,
        storefrontMode: tenants.storefrontMode,
        storefrontExternalOrigin: tenants.storefrontExternalOrigin,
        accentColor: tenants.accentColor,
        accentLight: tenants.accentLight,
        faviconUrl: tenants.faviconUrl,
        ogTitle: tenants.ogTitle,
        ogDescription: tenants.ogDescription,
        ogImageUrl: tenants.ogImageUrl,
        supportEmail: tenants.supportEmail,
        supportUrl: tenants.supportUrl,
        termsUrl: tenants.termsUrl,
        privacyUrl: tenants.privacyUrl,
        defaultHomeSpaceId: tenants.defaultHomeSpaceId,
        directMessagesEnabled: tenants.directMessagesEnabled,
        videoAutoplayDefault: tenants.videoAutoplayDefault,
        memberVideoAutoplayOverride: tenants.memberVideoAutoplayOverride,
        autoIssueInvoices: tenants.autoIssueInvoices,
        autoIssueInvoiceScope: tenants.autoIssueInvoiceScope,
        ksefSubmissionMode: tenants.ksefSubmissionMode,
        invoiceVatRatePercent: tenants.invoiceVatRatePercent,
        invoiceVatMode: tenants.invoiceVatMode,
        invoiceExemptionBasisKind: tenants.invoiceExemptionBasisKind,
        invoiceExemptionBasis: tenants.invoiceExemptionBasis,
        invoicingProvider: tenants.invoicingProvider,
        invoiceSellerName: tenants.invoiceSellerName,
        invoiceSellerAddress: tenants.invoiceSellerAddress,
        crossBorderVat: tenants.crossBorderVat,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          name: row.name,
          defaultLanguage: row.defaultLanguage,
          socialLinks: row.socialLinks,
          billingPortalUrl: row.billingPortalUrl,
          bunnyStreamLibraryId: row.bunnyStreamLibraryId,
          bunnyStreamCdnHostname: row.bunnyStreamCdnHostname,
          logoUrl: row.logoUrl,
          logoDarkUrl: row.logoDarkUrl,
          signInNotice: row.signInNotice,
          analyticsTagId: row.analyticsTagId,
          analyticsMetaPixelId: row.analyticsMetaPixelId,
          analyticsMetaCapiEnabled: row.analyticsMetaCapiEnabled,
          analyticsMetaCapiTestEventCode: row.analyticsMetaCapiTestEventCode,
          analyticsMetaCapiConsentHeading: row.analyticsMetaCapiConsentHeading,
          analyticsMetaCapiConsentBody: row.analyticsMetaCapiConsentBody,
          analyticsMetaCapiConsentAcceptLabel: row.analyticsMetaCapiConsentAcceptLabel,
          analyticsMetaCapiConsentDeclineLabel: row.analyticsMetaCapiConsentDeclineLabel,
          analyticsConsentCookieName: row.analyticsConsentCookieName,
          analyticsConsentCookieValue: row.analyticsConsentCookieValue,
          analyticsLoadWithoutConsent: row.analyticsLoadWithoutConsent,
          checkoutAppearance: row.checkoutAppearance === null ? null : checkoutAppearanceSchema.parse(row.checkoutAppearance),
          shippingRates: storedShippingRatesSchema.parse(row.shippingRates),
          inpostGeowidgetToken: row.inpostGeowidgetToken,
          checkoutReturnOrigins: row.checkoutReturnOrigins,
          storefront: { mode: row.storefrontMode, externalOrigin: row.storefrontMode === 'external' ? row.storefrontExternalOrigin : null },
          accentColor: row.accentColor,
          accentLight: row.accentLight,
          faviconUrl: row.faviconUrl,
          ogTitle: row.ogTitle,
          ogDescription: row.ogDescription,
          ogImageUrl: row.ogImageUrl,
          supportEmail: row.supportEmail,
          supportUrl: row.supportUrl,
          termsUrl: row.termsUrl,
          privacyUrl: row.privacyUrl,
          defaultHomeSpaceId: row.defaultHomeSpaceId,
          directMessagesEnabled: row.directMessagesEnabled,
          videoAutoplayDefault: row.videoAutoplayDefault,
          memberVideoAutoplayOverride: row.memberVideoAutoplayOverride,
          autoIssueInvoices: row.autoIssueInvoices,
          autoIssueInvoiceScope: row.autoIssueInvoiceScope,
          ksefSubmissionMode: row.ksefSubmissionMode,
          invoiceVatRatePercent:
            row.invoiceVatRatePercent === 5 ||
            row.invoiceVatRatePercent === 8 ||
            row.invoiceVatRatePercent === 23
              ? row.invoiceVatRatePercent
              : null,
          invoiceVatMode:
            row.invoiceVatMode === 'rate' || row.invoiceVatMode === 'exempt'
              ? row.invoiceVatMode
              : null,
          invoiceExemptionBasisKind:
            row.invoiceExemptionBasisKind === 'art_113_1' ||
            row.invoiceExemptionBasisKind === 'art_113_9' ||
            row.invoiceExemptionBasisKind === 'art_43_1' ||
            row.invoiceExemptionBasisKind === 'other_statute' ||
            row.invoiceExemptionBasisKind === 'other'
              ? row.invoiceExemptionBasisKind
              : null,
          invoiceExemptionBasis: row.invoiceExemptionBasis,
          invoicingProvider: row.invoicingProvider,
          invoiceSellerName: row.invoiceSellerName,
          invoiceSellerAddress: row.invoiceSellerAddress,
          crossBorderVat: storedCrossBorderVat(row.crossBorderVat),
        }
      : null;
  },
  changeSettings: async (tenantId, change) => db.transaction(async (tx): Promise<Result<TenantSettings, AppError> | null> => {
    // No key column changes, so foreign-key inserts that reference this tenant (key events, proposals) need not wait behind it.
    const [locked] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    if (!locked) return null;
    const current = await createTenantRepository(tx).findSettings(tenantId);
    if (current === null) return null;
    const changes = await change(current, {
      listSurfaceAssignments: (lockedTenantId) => createSurfaceAssignmentRepository(tx).listByTenant(lockedTenantId),
      findSpace: (lockedTenantId, spaceId) => createSpaceRepository(tx).findById(lockedTenantId, spaceId),
      firstDestinationChoiceSaleDate: (lockedTenantId) => createOrderVatDecisionRepository(tx).firstDestinationChoiceSaleDate(lockedTenantId),
    });
    if (!changes.ok) return changes;
    await tx
      .update(tenants)
      .set({ ...tenantSettingsColumns(changes.value), contentVersion: sql`${tenants.contentVersion} + 1` })
      .where(eq(tenants.id, tenantId));
    return ok({ ...current, ...changes.value });
  }, { isolationLevel: 'read committed' }),
  createTenantWithOwnerGrant: async (input, options) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('together:first-tenant'))`);
      if (options?.requireEmpty === true) {
        const existing = await tx.select({ id: tenants.id }).from(tenants).limit(1);
        if (existing.length > 0) return null;
      }
      if (options?.idempotentOwner === true) {
        const verifiedOwner = await tx.select({ id: user.id }).from(user)
          .where(and(eq(user.id, input.ownerGrant.userId), eq(user.emailVerified, true))).for('share');
        if (verifiedOwner.length !== 1) return null;
        const existing = await tx.select().from(tenants).where(eq(tenants.slug, input.tenant.slug)).limit(1);
        const tenant = existing[0];
        if (tenant !== undefined) {
          const owners = await tx.select({ userId: tenantAdmins.userId }).from(tenantAdmins)
            .where(and(eq(tenantAdmins.tenantId, tenant.id), eq(tenantAdmins.role, 'owner')));
          return owners.length === 1 && owners[0]?.userId === input.ownerGrant.userId
            ? tenantSchema.parse(tenant)
            : null;
        }
      }
      const rows = await tx
        .insert(tenants)
        .values(input.tenant)
        .returning({
          id: tenants.id,
          slug: tenants.slug,
          name: tenants.name,
          status: tenants.status,
          plan: tenants.plan,
          contentVersion: tenants.contentVersion,
        });
      const tenant = rows[0];
      if (tenant === undefined) throw new Error('Tenant insert did not return a row');
      await tx.insert(tenantAdmins).values({
        id: input.ownerGrant.id,
        tenantId: input.tenant.id,
        userId: input.ownerGrant.userId,
        role: input.ownerGrant.staffRole,
      });
      if (input.provisionAudit !== undefined) {
        await tx.insert(tenantAuditEvents).values(input.provisionAudit);
      }
      return tenant;
    }, { isolationLevel: 'read committed' }),
  hasAny: async () => {
    const rows = await db.select({ id: tenants.id }).from(tenants).limit(1);
    return rows.length > 0;
  },
});

/**
 * The directory is the only cross-tenant enumeration that reaches a public
 * surface (`/api/health/deep`), so the synthetic smoke tenant is dropped from it
 * on production rather than being listed or probed there.
 */
export const createTenantDirectory = (db: Db, hideSmokeTenant = false): TenantDirectory => ({
  listAll: () => db
    .select(tenantColumnsWithoutOrganization())
    .from(tenants)
    .where(hideSmokeTenant ? ne(tenants.id, SMOKE_TENANT_ID) : undefined)
    .orderBy(asc(tenants.slug)),
});

export const createTermsConsentRepository = (db: Db): TermsConsentRepository => ({
  record: async (tenantId, consent) => {
    await db.insert(consents).values({ ...consent, tenantId });
  },
  listByEmail: async (tenantId, email) => {
    const rows = await db
      .select()
      .from(consents)
      .where(and(eq(consents.tenantId, tenantId), eq(consents.email, email)))
      .orderBy(asc(consents.acceptedAt));
    return rows.map((row) => termsConsentSchema.parse(row));
  },
});

export const createCheckoutConsentCaptureRepository = (
  db: Db,
): CheckoutConsentCaptureRepository => ({
  create: async (tenantId, input) => {
    await db.insert(checkoutConsentCaptures).values({ ...input, tenantId });
  },
  findById: async (tenantId, id): Promise<CheckoutConsentCapture | null> => {
    const rows = await db
      .select({ capture: checkoutConsentCaptures.capture })
      .from(checkoutConsentCaptures)
      .where(
        and(
          eq(checkoutConsentCaptures.tenantId, tenantId),
          eq(checkoutConsentCaptures.id, id),
        ),
      )
      .limit(1);
    return rows[0]?.capture ?? null;
  },
});

export const createOnboardingStateRepository = (db: Db): OnboardingStateRepository => ({
  findDismissedAt: async (tenantId) => {
    const rows = await db
      .select({ onboardingDismissedAt: tenants.onboardingDismissedAt })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return rows[0]?.onboardingDismissedAt ?? null;
  },
  findSignals: async (tenantId) => {
    const [row] = await db
      .select({
        dismissedAt: tenants.onboardingDismissedAt,
        hasCourse: sql<boolean>`exists (select 1 from ${courses} as c where c.tenant_id = ${tenantId})`,
        hasLesson: sql<boolean>`exists (select 1 from ${courseLessons} as cl where cl.tenant_id = ${tenantId})`,
        hasPublishedProduct: sql<boolean>`exists (select 1 from ${products} as p where p.tenant_id = ${tenantId} and p.published = true)`,
        hasProductWithActivePrice: sql<boolean>`exists (select 1 from ${productPrices} as pp inner join ${products} as p on p.tenant_id = pp.tenant_id and p.id = pp.product_id where pp.tenant_id = ${tenantId} and pp.active = true and pp.imported = false)`,
        hasMember: sql<boolean>`exists (select 1 from ${members} as m where m.tenant_id = ${tenantId})`,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return row ?? {
      dismissedAt: null,
      hasCourse: false,
      hasLesson: false,
      hasPublishedProduct: false,
      hasProductWithActivePrice: false,
      hasMember: false,
    };
  },
  dismiss: async (tenantId, dismissedAt) => {
    await db
      .update(tenants)
      .set({ onboardingDismissedAt: dismissedAt })
      .where(eq(tenants.id, tenantId));
  },
});

export const createAccountIdentityReader = (db: Db): AccountIdentityReader => ({
  findById: async (userId) => {
    const [row] = await db
      .select({ userId: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    return row ?? null;
  },
});

export const createAccountSecurityReader = (db: Db): AccountSecurityReader => ({
  read: async (userId) => {
    const [credentialRows, twoFactorRows] = await Promise.all([
      db
        .select({ id: account.id })
        .from(account)
        .where(and(
          eq(account.userId, userId),
          eq(account.providerId, 'credential'),
          isNotNull(account.password),
        ))
        .limit(1),
      db
        .select({ enabled: user.twoFactorEnabled, verified: twoFactor.verified })
        .from(user)
        .leftJoin(twoFactor, and(
          eq(twoFactor.userId, user.id),
          eq(twoFactor.verified, true),
        ))
        .where(eq(user.id, userId))
        .limit(1),
    ]);
    const twoFactorRow = twoFactorRows[0];
    return {
      hasPassword: credentialRows.length > 0,
      twoFactorEnabled: twoFactorRow?.enabled === true && twoFactorRow.verified === true,
    };
  },
});

export const createTenantTeamRepository = (db: Db): TenantTeamRepository => ({
  list: async (tenantId) => {
    const [active, invited] = await Promise.all([
      db.select({
        userId: tenantAdmins.userId,
        email: user.email,
        name: user.name,
        role: tenantAdmins.role,
      }).from(tenantAdmins)
        .innerJoin(user, eq(tenantAdmins.userId, user.id))
        .where(eq(tenantAdmins.tenantId, tenantId))
        .orderBy(desc(tenantAdmins.role), asc(user.email)),
      db.select({
        userId: tenantAdminInvitations.userId,
        email: tenantAdminInvitations.email,
        invitedAt: tenantAdminInvitations.invitedAt,
      }).from(tenantAdminInvitations)
        .where(eq(tenantAdminInvitations.tenantId, tenantId))
        .orderBy(asc(tenantAdminInvitations.email)),
    ]);
    return [
      ...active.map((row) => tenantTeamMemberSchema.parse({ ...row, status: 'active' })),
      ...invited.map((row) => tenantTeamMemberSchema.parse({ ...row, name: null, role: 'admin', status: 'invited' })),
    ];
  },
  findOrganizationStaff: async (tenantId) => {
    const linked = await db.select({ id: organizations.id, slug: organizations.slug, name: organizations.name })
      .from(tenants)
      .innerJoin(organizations, and(eq(organizations.id, tenants.organizationId), eq(organizations.status, 'active')))
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const organization = linked[0];
    if (organization === undefined) return null;
    const rows = await db.select({
      userId: organizationMembers.userId,
      email: user.email,
      name: user.name,
      role: organizationMembers.role,
    }).from(organizationMembers)
      .innerJoin(user, eq(organizationMembers.userId, user.id))
      .where(eq(organizationMembers.organizationId, organization.id))
      .orderBy(desc(organizationMembers.role), asc(user.email));
    return tenantTeamOrganizationSchema.parse({
      ...organization,
      members: rows.map(({ role, ...row }) => ({ ...row, role: ORGANIZATION_DERIVED_STAFF_ROLE[role], source: 'organization' })),
    });
  },
  inviteAdmin: async (tenantId, userId, email, id, audit) => db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update');
    const active = await tx.select({ id: tenantAdmins.id }).from(tenantAdmins).where(and(
      eq(tenantAdmins.tenantId, tenantId), eq(tenantAdmins.userId, userId),
    ));
    if (active.length > 0) return false;
    const rows = await tx.insert(tenantAdminInvitations)
      .values({ id, tenantId, userId, email: normalizeEmail(email), invitedAt: audit.at })
      .onConflictDoNothing({ target: [tenantAdminInvitations.tenantId, tenantAdminInvitations.userId] })
      .returning({ id: tenantAdminInvitations.id });
    if (rows.length === 0) return false;
    await tx.insert(tenantAuditEvents).values({ ...audit, tenantId });
    return true;
  }, { isolationLevel: 'read committed' }),
  activateInvitation: async (tenantId, userId, id, audit) => db.transaction(async (tx) => {
    const accounts = await tx.select({ email: user.email, emailVerified: user.emailVerified }).from(user)
      .where(eq(user.id, userId)).for('update');
    const account = accounts[0];
    if (account?.emailVerified !== true) return false;
    const invitations = await tx.delete(tenantAdminInvitations).where(and(
      eq(tenantAdminInvitations.tenantId, tenantId), eq(tenantAdminInvitations.userId, userId),
      eq(tenantAdminInvitations.email, normalizeEmail(account.email)),
    )).returning({ id: tenantAdminInvitations.id });
    if (invitations.length === 0) return false;
    await tx.insert(tenantAdmins).values({ id, tenantId, userId, role: 'admin' })
      .onConflictDoNothing({ target: [tenantAdmins.tenantId, tenantAdmins.userId] });
    await tx.insert(tenantAuditEvents).values({ ...audit, tenantId });
    return true;
  }, { isolationLevel: 'read committed' }),
  revokeInvitation: async (tenantId, userId, audit) => db.transaction(async (tx) => {
    const rows = await tx.delete(tenantAdminInvitations).where(and(
      eq(tenantAdminInvitations.tenantId, tenantId), eq(tenantAdminInvitations.userId, userId),
    )).returning({ id: tenantAdminInvitations.id });
    if (rows.length === 0) return false;
    await tx.insert(tenantAuditEvents).values({ ...audit, tenantId });
    return true;
  }),
  removeAdmin: async (tenantId, userId, audit) => db.transaction(async (tx) => {
    const rows = await tx
      .delete(tenantAdmins)
      .where(and(
        eq(tenantAdmins.tenantId, tenantId),
        eq(tenantAdmins.userId, userId),
        eq(tenantAdmins.role, 'admin'),
      ))
      .returning({ id: tenantAdmins.id });
    if (rows.length === 0) return false;
    await tx.insert(tenantAuditEvents).values({ ...audit, tenantId });
    return true;
  }),
});

export const effectiveStaffGrantOf = (directRole: string | null, organizationRole: string | null): ReturnType<typeof effectiveStaffGrant> => {
  const organization = organizationRoleSchema.safeParse(organizationRole);
  return effectiveStaffGrant(directRole === null ? null : parseStaffRole(directRole), organization.success ? organization.data : null);
};

export const createTenantAccessReader = (db: Db): TenantAccessReader => {
  const grantQuery = (userId: string) =>
    db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        status: tenants.status,
        plan: tenants.plan,
        contentVersion: tenants.contentVersion,
        directRole: tenantAdmins.role,
        organizationRole: organizationMembers.role,
      })
      .from(tenants)
      .leftJoin(tenantAdmins, and(eq(tenantAdmins.tenantId, tenants.id), eq(tenantAdmins.userId, userId)))
      .leftJoin(organizations, and(eq(organizations.id, tenants.organizationId), eq(organizations.status, 'active')))
      .leftJoin(organizationMembers, and(
        eq(organizationMembers.organizationId, organizations.id),
        eq(organizationMembers.organizationId, tenants.organizationId),
        eq(organizationMembers.userId, userId),
      ));
  const hasGrant = or(isNotNull(tenantAdmins.id), isNotNull(organizationMembers.id));

  const toMembership = (
    row: Tenant & { directRole: string | null; organizationRole: string | null },
  ): Membership | null => {
    const grant = effectiveStaffGrantOf(row.directRole, row.organizationRole);
    return grant
      ? {
          tenant: {
            id: row.id,
            slug: row.slug,
            name: row.name,
            status: row.status,
            plan: row.plan,
            contentVersion: row.contentVersion,
          },
          ...grant,
        }
      : null;
  };

  return {
    listTenantsForStaff: async (userId) => {
      const rows = await grantQuery(userId).where(hasGrant);
      const memberships: Membership[] = [];
      for (const row of rows) {
        const membership = toMembership(row);
        if (membership) memberships.push(membership);
      }
      return memberships;
    },
    listStaffForTenant: async (tenantId) => {
      const rows = await db
        .select({
          userId: tenantAdmins.userId,
          email: user.email,
          staffRole: tenantAdmins.role,
          language: members.language,
        })
        .from(tenantAdmins)
        .innerJoin(user, eq(tenantAdmins.userId, user.id))
        .leftJoin(
          members,
          and(
            eq(members.tenantId, tenantId),
            eq(members.userId, tenantAdmins.userId),
            isNull(members.deletedAt),
          ),
        )
        .where(eq(tenantAdmins.tenantId, tenantId));
      return rows.flatMap((row) => {
        const staffRole = parseStaffRole(row.staffRole);
        return staffRole === null
          ? []
          : [{ userId: row.userId, email: row.email, staffRole, language: row.language ?? null }];
      });
    },
    findStaffGrant: async (userId, lookup) => {
      const tenantCondition =
        'tenantId' in lookup ? eq(tenants.id, lookup.tenantId) : eq(tenants.slug, lookup.tenantSlug);
      const rows = await grantQuery(userId)
        .where(and(tenantCondition, hasGrant))
        .limit(1);
      const row = rows[0];
      return row ? toMembership(row) : null;
    },
    findMember: async (tenantId, userId) => {
      const rows = await db
        .select()
        .from(members)
        .where(and(eq(members.userId, userId), eq(members.tenantId, tenantId)))
        .limit(1);
      return rows[0] ?? null;
    },
  };
};

const firstRow = (result: unknown): unknown => {
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) {
    throw new Error('Schema status query did not return rows');
  }
  const row = result.rows[0];
  if (row === undefined) throw new Error('Schema status query returned no rows');
  return row;
};

const numberField = (row: unknown, field: string): number => {
  if (typeof row !== 'object' || row === null || !(field in row)) {
    throw new Error(`Schema status query did not return ${field}`);
  }
  const value = Object.entries(row).find(([key]) => key === field)?.[1];
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(parsed)) throw new Error(`Schema status query returned invalid ${field}`);
  return parsed;
};

const FINGERPRINT_CACHE_TTL_MS = 60_000;

type FingerprintStatus = {
  schemaFingerprint: string | null;
  schemaFingerprintMatch: boolean | null;
};

const readFingerprintStatus = async (db: Db): Promise<FingerprintStatus> => {
  try {
    const hash = fingerprintHash(await introspectSchema(db));
    return {
      schemaFingerprint: shortFingerprint(hash),
      schemaFingerprintMatch: hash === committedFingerprint.hash,
    };
  } catch {
    return { schemaFingerprint: null, schemaFingerprintMatch: null };
  }
};

export const createHealthPort = (db: Db): HealthPort => {
  let cached: { at: number; value: FingerprintStatus } | null = null;
  const fingerprintStatus = async (): Promise<FingerprintStatus> => {
    const now = Date.now();
    if (cached !== null && now - cached.at < FINGERPRINT_CACHE_TTL_MS) return cached.value;
    const value = await readFingerprintStatus(db);
    cached = { at: now, value };
    return value;
  };

  return {
    pingDatabase: async () => {
      try {
        await db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
    migrationCounts: async () => {
      const expected = migrationJournal.entries.length;
      const lastJournalWhen = migrationJournal.entries.at(-1)?.when ?? 0;
      try {
        const result = await db.execute(
          sql`select count(*)::int as applied, coalesce(max(created_at), 0) as latest from public.__drizzle_migrations`,
        );
        const row = firstRow(result);
        return { expected, applied: numberField(row, 'applied'), current: numberField(row, 'latest') >= lastJournalWhen };
      } catch (error) {
        return { expected, applied: null, journal: undefinedRelation(error) ? 'missing' : 'unreadable' };
      }
    },
    schemaStatus: async () => {
      const expectedMigrations = migrationJournal.entries.length;
      const lastJournalWhen = migrationJournal.entries.at(-1)?.when ?? 0;
      const fingerprint = await fingerprintStatus();
      try {
        const result = await db.execute(
          sql`select count(*)::int as applied, coalesce(max(created_at), 0) as latest from public.__drizzle_migrations`,
        );
        const row = firstRow(result);
        return {
          expectedMigrations,
          appliedMigrations: numberField(row, 'applied'),
          schemaCurrent: numberField(row, 'latest') >= lastJournalWhen,
          ...fingerprint,
        };
      } catch (error) {
        return {
          expectedMigrations,
          appliedMigrations: null,
          migrationJournal: undefinedRelation(error) ? 'missing' : 'unreadable',
          schemaCurrent: false,
          ...fingerprint,
        };
      }
    },
  };
};
