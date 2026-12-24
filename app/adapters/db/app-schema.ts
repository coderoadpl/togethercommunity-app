import type { ConsentDefinitionVersion } from '#core/domain/index.js';
import type { MarketingOutboxPayload } from '#core/domain/marketing-outbox.js';
import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, check, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { PLATFORM_AUDIT_ACTIONS } from '#core/domain/platform-data-reset.js';

import { DEFAULT_LANGUAGE, DEFAULT_SHIPX_COURIER_SENDING_METHOD, DEFAULT_SHIPX_LOCKER_SENDING_METHOD, SHIPX_COURIER_SENDING_METHODS, SHIPX_LOCKER_SENDING_METHODS } from '#core/domain/index.js';

import { user } from './auth-schema.js';
import { buyerOrderReference } from './buyer-order-reference.js';
import { organizations } from './organization-schema.js';

import type {
  OrderShipment,
  StoredProductCompliance,
  ProductImage,
  ProductPersonalization,
  OrderShipping,
  ShippingRate,
  ShipxSender,
  MarketingListRule,
  MarketingAudienceSnapshot,
  MarketingImportCounts,
  MarketingImportRow,
  ImportActor,
  MarketingImportCreateInput,
  AccessItem,
  Campaign,
  Chapter,
  CheckoutConsentCapture,
  CheckoutAppearance,
  BillingData,
  OrderLine,
  OrderAttribution,
  InvoiceEvent,
  Invoice,
  CouponScope,
  ConsentDocumentRef,
  ConsentDocumentVersionRef,
  ConsentEvidence,
  DmReportMessage,
  DnsRecord,
  DomainDnsRecord,
  EmailEventType,
  EmailEventMailKind,
  LessonBlock,
  HeuristicSignal,
  SchedulerRunKind,
  SchedulerRunStatus,
  SchedulerRunTotals,
  SchedulerRunTrigger,
  StorageCorsProbeResult,
  TenantDomainEventKind,
  TenantApiKeyScope,
  ApplicationKeyScope,
} from '#core/domain/index.js';

export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    status: text('status', { enum: ['active', 'suspended'] }).notNull().default('active'),
    plan: text('plan', { enum: ['self_hosted', 'hosted', 'hosted_pro'] }).notNull().default('self_hosted'),
    defaultLanguage: text('default_language', { enum: ['pl', 'en'] }).notNull().default(DEFAULT_LANGUAGE),
    createdAt: text('created_at').notNull(),
    contentVersion: integer('content_version').notNull().default(1),
    billingPortalUrl: text('billing_portal_url'),
    bunnyStreamLibraryId: text('bunny_stream_library_id'),
    bunnyStreamCdnHostname: text('bunny_stream_cdn_hostname'),
    onboardingDismissedAt: text('onboarding_dismissed_at'),
    logoUrl: text('logo_url'),
    logoDarkUrl: text('logo_dark_url'),
    analyticsTagId: text('analytics_tag_id'),
    analyticsMetaPixelId: text('analytics_meta_pixel_id'),
    analyticsMetaCapiEnabled: boolean('analytics_meta_capi_enabled').notNull().default(false),
    analyticsMetaCapiTestEventCode: text('analytics_meta_capi_test_event_code'),
    analyticsMetaCapiConsentHeading: text('analytics_meta_capi_consent_heading'),
    analyticsMetaCapiConsentBody: text('analytics_meta_capi_consent_body'),
    analyticsMetaCapiConsentAcceptLabel: text('analytics_meta_capi_consent_accept_label'),
    analyticsMetaCapiConsentDeclineLabel: text('analytics_meta_capi_consent_decline_label'),
    analyticsConsentCookieName: text('analytics_consent_cookie_name'),
    analyticsConsentCookieValue: text('analytics_consent_cookie_value'),
    analyticsLoadWithoutConsent: boolean('analytics_load_without_consent').notNull().default(false),
    checkoutAppearance: jsonb('checkout_appearance').$type<CheckoutAppearance>(),
    shippingRates: jsonb('shipping_rates').$type<ShippingRate[]>().notNull().default([]),
    inpostGeowidgetToken: text('inpost_geowidget_token'),
    checkoutReturnOrigins: jsonb('checkout_return_origins').$type<string[]>().notNull().default([]),
    storefrontMode: text('storefront_mode', { enum: ['builtin', 'external'] }).notNull().default('builtin'),
    storefrontExternalOrigin: text('storefront_external_origin'),
    shipxEnvironment: text('shipx_environment', { enum: ['sandbox', 'production'] }).notNull().default('sandbox'),
    shipxSender: jsonb('shipx_sender').$type<ShipxSender>(),
    shipxLockerSendingMethod: text('shipx_locker_sending_method', { enum: SHIPX_LOCKER_SENDING_METHODS }).notNull().default(DEFAULT_SHIPX_LOCKER_SENDING_METHOD),
    shipxCourierSendingMethod: text('shipx_courier_sending_method', { enum: SHIPX_COURIER_SENDING_METHODS }).notNull().default(DEFAULT_SHIPX_COURIER_SENDING_METHOD),
    signInNotice: jsonb('sign_in_notice').$type<{ enabled: boolean; text: string }>().notNull().default({ enabled: false, text: '' }),
    accentColor: text('accent_color'),
    accentLight: text('accent_light'),
    faviconUrl: text('favicon_url'),
    socialLinks: jsonb('social_links').$type<Array<{ label: string; url: string }>>().notNull().default([]),
    ogTitle: text('og_title'),
    ogDescription: text('og_description'),
    ogImageUrl: text('og_image_url'),
    supportEmail: text('support_email'),
    supportUrl: text('support_url'),
    termsUrl: text('terms_url'),
    privacyUrl: text('privacy_url'),
    defaultHomeSpaceId: text('default_home_space_id'),
    directMessagesEnabled: boolean('direct_messages_enabled').notNull().default(true),
    videoAutoplayDefault: boolean('video_autoplay_default').notNull().default(false),
    memberVideoAutoplayOverride: boolean('member_video_autoplay_override').notNull().default(false),
    autoIssueInvoices: boolean('auto_issue_invoices').notNull().default(false),
    autoIssueInvoiceScope: text('auto_issue_invoice_scope', { enum: ['b2b_only', 'all'] })
      .notNull()
      .default('b2b_only'),
    invoiceVatRatePercent: integer('invoice_vat_rate_percent'),
    invoiceVatMode: text('invoice_vat_mode', { enum: ['rate', 'exempt'] }).notNull().default('rate'),
    invoiceExemptionBasisKind: text('invoice_exemption_basis_kind', {
      enum: ['art_113_1', 'art_113_9', 'art_43_1', 'other_statute', 'other'],
    }),
    invoiceExemptionBasis: text('invoice_exemption_basis'),
    invoicingProvider: text('invoicing_provider', { enum: ['ifirma', 'ksef'] }),
    ksefSubmissionMode: text('ksef_submission_mode', { enum: ['automatic', 'manual'] }).notNull().default('automatic'),
    invoiceSellerName: text('invoice_seller_name'),
    invoiceSellerAddress: text('invoice_seller_address'),
    crossBorderVat: jsonb('cross_border_vat'),
    organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'restrict' }),
  },
  (table) => [
    uniqueIndex('tenants_slug_uidx').on(table.slug),
    index('tenants_organization_idx').on(table.organizationId),
    check('tenants_status_check', sql`${table.status} IN ('active', 'suspended')`),
    check('tenants_plan_check', sql`${table.plan} IN ('self_hosted', 'hosted', 'hosted_pro')`),
    check('tenants_default_language_check', sql`${table.defaultLanguage} IN ('pl', 'en')`),
    check('tenants_invoice_vat_mode_check', sql`${table.invoiceVatMode} IN ('rate', 'exempt')`),
    check('tenants_shipx_environment_check', sql`${table.shipxEnvironment} IN ('sandbox', 'production')`),
    check('tenants_storefront_mode_check', sql`${table.storefrontMode} IN ('builtin', 'external')`),
    check('tenants_storefront_external_origin_check', sql`${table.storefrontMode} = 'external' OR ${table.storefrontExternalOrigin} IS NULL`),
    check('tenants_shipx_locker_sending_method_check', sql`${table.shipxLockerSendingMethod} IN ('parcel_locker', 'pop', 'dispatch_order')`),
    check('tenants_shipx_courier_sending_method_check', sql`${table.shipxCourierSendingMethod} IN ('pop', 'dispatch_order')`),
  ],
);

export const consents = pgTable(
  'consents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id'),
    email: text('email'),
    source: text('source', { enum: ['register', 'checkout'] }).notNull(),
    termsUrl: text('terms_url'),
    privacyUrl: text('privacy_url'),
    acceptedAt: text('accepted_at').notNull(),
    retentionStartedAt: timestamp('retention_started_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    index('consents_tenant_email_idx').on(table.tenantId, table.email),
    index('consents_tenant_retention_started_idx').on(table.tenantId, table.retentionStartedAt),
  ],
);

export const tenantDocuments = pgTable(
  'tenant_documents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    status: text('status', { enum: ['draft', 'published', 'archived'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [uniqueIndex('tenant_documents_tenant_slug_uidx').on(table.tenantId, table.slug)],
);

export const tenantDocumentVersions = pgTable(
  'tenant_document_versions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    documentId: text('document_id').notNull().references(() => tenantDocuments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    createdBy: text('created_by'),
  },
  (table) => [
    uniqueIndex('tenant_document_versions_tenant_document_version_uidx')
      .on(table.tenantId, table.documentId, table.version),
  ],
);

export const consentDefinitions = pgTable(
  'consent_definitions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    kind: text('kind', { enum: ['required_terms', 'optional_marketing'] }).notNull(),
    channel: text('channel', { enum: ['email'] }).notNull(),
    doubleOptIn: boolean('double_opt_in').notNull().default(true),
    footerLabel: text('footer_label'),
    documentRef: jsonb('document_ref').$type<ConsentDocumentRef>().notNull(),
    status: text('status', { enum: ['active', 'archived'] }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    uniqueIndex('consent_definitions_tenant_id_uidx').on(table.tenantId, table.id),
    uniqueIndex('consent_definitions_tenant_key_uidx').on(table.tenantId, table.key),
  ],
);

export const consentDefinitionVersions = pgTable(
  'consent_definition_versions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    definitionId: text('definition_id').notNull().references(() => consentDefinitions.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    label: text('label').notNull(),
    documentVersionRef: jsonb('document_version_ref').$type<ConsentDocumentVersionRef>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    createdBy: text('created_by'),
  },
  (table) => [
    uniqueIndex('consent_definition_versions_tenant_definition_version_uidx')
      .on(table.tenantId, table.definitionId, table.version),
  ],
);

export const marketingConsents = pgTable(
  'marketing_consents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id'),
    email: text('email').notNull(),
    definitionId: text('definition_id').notNull().references(() => consentDefinitions.id, { onDelete: 'restrict' }),
    definitionVersion: integer('definition_version').notNull(),
    wordingSnapshot: text('wording_snapshot').notNull(),
    documentRefSnapshot: jsonb('document_ref_snapshot').$type<ConsentDocumentVersionRef>().notNull(),
    status: text('status', { enum: ['granted', 'confirmed', 'withdrawn'] }).notNull(),
    previousId: text('previous_id'),
    source: text('source', { enum: ['checkout', 'panel', 'import', 'api', 'preference_page', 'signup_form'] }).notNull(),
    evidence: jsonb('evidence').$type<ConsentEvidence>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
    retentionStartedAt: timestamp('retention_started_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    index('marketing_consents_tenant_email_definition_occurred_idx')
      .on(table.tenantId, table.email, table.definitionId, table.occurredAt.desc()),
    index('marketing_consents_tenant_retention_started_idx')
      .on(table.tenantId, table.retentionStartedAt),
  ],
);

export const tenantAdmins = pgTable(
  'tenant_admins',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    role: text('role', { enum: ['owner', 'admin'] }).notNull(),
  },
  (table) => [
    index('tenant_admins_tenantId_idx').on(table.tenantId),
    index('tenant_admins_userId_idx').on(table.userId),
    uniqueIndex('tenant_admins_tenant_user_uidx').on(table.tenantId, table.userId),
  ],
);

export const tenantAdminInvitations = pgTable(
  'tenant_admin_invitations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    invitedAt: text('invited_at').notNull(),
  },
  (table) => [uniqueIndex('tenant_admin_invitations_tenant_user_uidx').on(table.tenantId, table.userId)],
);

export const accountEmailChangeRequests = pgTable(
  'account_email_change_requests',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    newEmail: text('new_email').notNull(),
    language: text('language', { enum: ['pl', 'en'] }).notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('account_email_change_requests_token_hash_uidx').on(table.tokenHash),
    index('account_email_change_requests_user_idx').on(table.userId),
    index('account_email_change_requests_tenant_idx').on(table.tenantId),
    check('account_email_change_requests_language_check', sql`${table.language} IN ('pl', 'en')`),
    check('account_email_change_requests_token_hash_check', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const members = pgTable(
  'members',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    email: text('email').notNull(),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    avatarCleared: boolean('avatar_cleared').notNull().default(false),
    language: text('language', { enum: ['pl', 'en'] }),
    videoAutoplay: boolean('video_autoplay'),
    legacyId: text('legacy_id'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    marketingConsents: jsonb('marketing_consents')
      .$type<Record<string, boolean>>()
      .notNull()
      .default({}),
    externalCustomerIds: jsonb('external_customer_ids')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
    bannedAt: text('banned_at'),
    bannedReason: text('banned_reason'),
    bannedByUserId: text('banned_by_user_id'),
    dmOptOutAt: text('dm_opt_out_at'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    check('members_language_check', sql`${table.language} IS NULL OR ${table.language} IN ('pl', 'en')`),
    index('members_tenantId_idx').on(table.tenantId),
    index('members_userId_idx').on(table.userId),
    uniqueIndex('members_tenant_user_uidx').on(table.tenantId, table.userId),
    uniqueIndex('members_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
    index('members_tenant_banned_idx')
      .on(table.tenantId, table.bannedAt)
      .where(sql`${table.bannedAt} is not null`),
  ],
);

export const memberEvents = pgTable(
  'member_events',
  {
    id: text('id').notNull(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'member_events_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('restrict'),
    index('member_events_tenant_member_occurred_idx')
      .on(table.tenantId, table.memberId, table.occurredAt, table.sequence),
  ],
);

export const memberSignInProofs = pgTable(
  'member_sign_in_proofs',
  {
    tenantId: text('tenant_id').notNull(),
    eventId: text('event_id').notNull(),
    memberId: text('member_id').notNull(),
    userId: text('user_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.eventId] }),
    foreignKey({
      name: 'member_sign_in_proofs_event_fk',
      columns: [table.tenantId, table.eventId],
      foreignColumns: [memberEvents.tenantId, memberEvents.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'member_sign_in_proofs_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'member_sign_in_proofs_account_fk',
      columns: [table.userId],
      foreignColumns: [user.id],
    }).onDelete('cascade'),
    index('member_sign_in_proofs_member_account_idx').on(table.tenantId, table.memberId, table.userId),
    index('member_sign_in_proofs_account_idx').on(table.userId),
  ],
);

export const erasedMemberImports = pgTable(
  'erased_member_imports',
  {
    memberId: text('member_id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    legacyId: text('legacy_id'),
    emailHmac: text('email_hmac').notNull(),
    erasedAt: text('erased_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.memberId] }),
    index('erased_member_imports_tenant_email_hmac_idx').on(table.tenantId, table.emailHmac),
    uniqueIndex('erased_member_imports_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const products = pgTable(
  'products',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['course', 'digital_download', 'membership', 'physical'] }).notNull().default('course'),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    coverUrl: text('cover_url'),
    images: jsonb('images').$type<ProductImage[]>().notNull().default([]),
    priceCents: integer('price_cents').notNull(),
    vatRate: jsonb('vat_rate').$type<5 | 8 | 23 | 'exempt'>(),
    vatExemptionBasis: text('vat_exemption_basis'),
    currency: text('currency').notNull(),
    published: boolean('published').notNull().default(false),
    everPublished: boolean('ever_published').default(false),
    visibility: text('visibility', { enum: ['listed', 'unlisted'] }).notNull().default('listed'),
    salesChannel: text('sales_channel', { enum: ['any', 'sales_links_only'] }).notNull().default('any'),
    deliveryMethod: text('delivery_method', { enum: ['pickup', 'shipping'] }).notNull().default('pickup'),
    parcelTemplate: text('parcel_template', { enum: ['small', 'medium', 'large'] }).notNull().default('medium'),
    compliance: jsonb('compliance').$type<StoredProductCompliance>(),
    personalization: jsonb('personalization').$type<ProductPersonalization>(),
    variantGroup: text('variant_group'),
    variantLabel: text('variant_label'),
    variantPosition: integer('variant_position'),
    accessItems: jsonb('access_items').$type<AccessItem[]>().notNull().default([]),
    checkoutConsentDefinitionIds: jsonb('checkout_consent_definition_ids').$type<string[]>().notNull().default([]),
    legacyId: text('legacy_id'),
    // ISO 8601 string; the domain speaks ISO strings, not driver-specific Dates.
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('products_tenantId_idx').on(table.tenantId),
    index('products_tenant_variant_group_idx').on(table.tenantId, table.variantGroup),
    check('products_visibility_check', sql`${table.visibility} in ('listed', 'unlisted')`),
    check('products_sales_channel_check', sql`${table.salesChannel} in ('any', 'sales_links_only')`),
    check('products_delivery_method_check', sql`${table.deliveryMethod} in ('pickup', 'shipping')`),
    check('products_parcel_template_check', sql`${table.parcelTemplate} in ('small', 'medium', 'large')`),
    check('products_variant_position_check', sql`${table.variantPosition} is null or ${table.variantPosition} between 0 and 9999`),
    uniqueIndex('products_tenant_slug_uidx').on(table.tenantId, table.slug),
    uniqueIndex('products_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const productPrices = pgTable(
  'product_prices',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    productId: text('product_id').notNull(),
    kind: text('kind', { enum: ['one_time', 'recurring'] }).notNull(),
    interval: text('interval', { enum: ['day', 'week', 'month', 'year'] }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    active: boolean('active').notNull().default(true),
    providerPriceId: text('provider_price_id'),
    imported: boolean('imported').notNull().default(false),
    intervalCount: integer('interval_count').notNull().default(1),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'product_prices_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    check('product_prices_imported_inactive', sql`NOT ${table.imported} OR NOT ${table.active}`),
    check('product_prices_interval_count_positive', sql`${table.intervalCount} > 0`),
    index('product_prices_tenantId_idx').on(table.tenantId),
    index('product_prices_tenant_product_idx').on(table.tenantId, table.productId),
  ],
);

export const productDownloadAssets = pgTable(
  'product_download_assets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    productId: text('product_id').notNull(),
    lineageId: text('lineage_id').notNull(),
    versionNumber: integer('version_number').notNull().default(1),
    versionNote: text('version_note'),
    supersededAt: text('superseded_at'),
    replacesAssetId: text('replaces_asset_id'),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull(),
    status: text('status', { enum: ['pending', 'ready'] }).notNull().default('pending'),
    createdAt: text('created_at').notNull(),
    sha256: text('sha256'),
  },
  (table) => [
    foreignKey({
      name: 'product_download_assets_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    uniqueIndex('product_download_assets_lineage_version_uidx').on(table.tenantId, table.lineageId, table.versionNumber),
    check('product_download_assets_version_positive', sql`${table.versionNumber} > 0`),
    index('product_download_assets_tenant_product_idx').on(table.tenantId, table.productId),
    uniqueIndex('product_download_assets_tenant_storage_key_uidx').on(table.tenantId, table.storageKey),
  ],
);

export const coupons = pgTable(
  'coupons',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    kind: text('kind', { enum: ['percent', 'amount'] }).notNull(),
    value: integer('value').notNull(),
    currency: text('currency'),
    scope: jsonb('scope').$type<CouponScope>().notNull(),
    appliesTo: text('applies_to', { enum: ['one_time', 'recurring', 'both'] }).notNull(),
    recurringDuration: text('recurring_duration', {
      enum: ['first_invoice', 'forever'],
    }).notNull().default('first_invoice'),
    startsAt: text('starts_at'),
    endsAt: text('ends_at'),
    maxRedemptions: integer('max_redemptions'),
    maxRedemptionsPerMember: integer('max_redemptions_per_member'),
    status: text('status', { enum: ['active', 'archived'] }).notNull().default('active'),
    partnerLabel: text('partner_label'),
    stripeCouponId: text('stripe_coupon_id'),
    stripePromotionCodeId: text('stripe_promotion_code_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('coupons_tenant_code_uidx').on(table.tenantId, sql`upper(${table.code})`),
    index('coupons_tenant_partner_created_idx').on(
      table.tenantId,
      table.partnerLabel,
      table.createdAt.desc(),
      table.id,
    ),
    index('coupons_tenant_created_idx').on(table.tenantId, table.createdAt.desc(), table.id),
  ],
);

export const couponEvents = pgTable(
  'coupon_events',
  {
    id: text('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupons.id, { onDelete: 'restrict' }),
    type: text('type', { enum: ['created', 'archived'] }).notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    index('coupon_events_tenant_coupon_occurred_idx').on(
      table.tenantId,
      table.couponId,
      table.occurredAt,
      table.sequence,
    ),
  ],
);

export const orders = pgTable(
  'orders',
  {
    mode: text('mode', { enum: ['live', 'test'] }).notNull().default('live'),
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    productId: text('product_id').notNull(),
    priceId: text('price_id').references(() => productPrices.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ['one_time', 'recurring'] }).notNull(),
    status: text('status', { enum: ['paid', 'pending', 'failed', 'refunded', 'partially_refunded'] }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    provider: text('provider', { enum: ['stripe', 'simulated'] }).notNull(),
    providerObjectIds: jsonb('provider_object_ids')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    couponId: text('coupon_id').references(() => coupons.id, { onDelete: 'set null' }),
    discountCents: integer('discount_cents').notNull().default(0),
    billing: jsonb('billing').$type<BillingData>(),
    billingCorrection: jsonb('billing_correction').$type<BillingData>(),
    invoiceRequested: boolean('invoice_requested'),
    attribution: jsonb('attribution').$type<OrderAttribution>(),
    clientReference: text('client_reference'),
    salesLinkId: text('sales_link_id'),
    lines: jsonb('lines').$type<OrderLine[]>().notNull().default([]),
    metaCapiConsent: text('meta_capi_consent', { enum: ['undecided', 'granted', 'denied'] }).notNull().default('undecided'),
    metaCapiConsentAt: timestamp('meta_capi_consent_at', { withTimezone: true, mode: 'string' }),
    metaCapiConsentTextVersion: text('meta_capi_consent_text_version'),
    metaCapiConsentSource: text('meta_capi_consent_source'),
    metaCapiConsentWithdrawnAt: timestamp('meta_capi_consent_withdrawn_at', { withTimezone: true, mode: 'string' }),
    shipping: jsonb('shipping').$type<OrderShipping>(),
    fulfilmentStatus: text('fulfilment_status', { enum: ['to_pack', 'shipped'] }),
    externalRefundFulfilmentEventId: text('external_refund_fulfilment_event_id'),
    shipment: jsonb('shipment').$type<OrderShipment>(),
    cancelReason: text('cancel_reason', { enum: ['out_of_stock'] }),
    verificationToken: text('verification_token').notNull().default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
    paidAt: timestamp('paid_at', { withTimezone: true, mode: 'string' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'orders_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'orders_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    uniqueIndex('orders_verification_token_uidx').on(table.verificationToken),
    uniqueIndex('orders_tenant_id_uidx').on(table.tenantId, table.id),
    index('orders_tenant_sales_link_idx').on(table.tenantId, table.salesLinkId),
    index('orders_tenant_created_idx').on(table.tenantId, table.createdAt.desc()),
    index('orders_tenant_member_idx').on(table.tenantId, table.memberId),
    index('orders_tenant_product_idx').on(table.tenantId, table.productId),
    index('orders_tenant_coupon_created_idx').on(table.tenantId, table.couponId, table.createdAt.desc()),
    index('orders_tenant_fulfilment_created_idx').on(table.tenantId, table.fulfilmentStatus, table.createdAt.desc())
      .where(sql`${table.fulfilmentStatus} is not null`),
    uniqueIndex('orders_tenant_provider_checkout_uidx')
      .on(table.tenantId, table.provider, sql`(${table.providerObjectIds}->>'checkoutSession')`)
      .where(sql`${table.providerObjectIds} ? 'checkoutSession'`),
    uniqueIndex('orders_tenant_provider_invoice_uidx')
      .on(table.tenantId, table.provider, sql`(${table.providerObjectIds}->>'invoice')`)
      .where(sql`${table.providerObjectIds} ? 'invoice'`),
  ],
);

export const invoices = pgTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    status: text('status', {
      enum: ['requested', 'queued', 'submitting', 'processing', 'issued', 'delivered', 'failed', 'conflict'],
    }).notNull(),
    provider: text('provider').notNull(),
    providerInvoiceId: text('provider_invoice_id'),
    invoiceNumber: text('invoice_number'),
    pdfUrl: text('pdf_url'),
    error: text('error'),
    issuedAt: text('issued_at'),
    createdAt: text('created_at').notNull(),
    ksef: jsonb('ksef').$type<Invoice['ksef']>(),
  },
  (table) => [
    index('invoices_tenant_order_idx').on(table.tenantId, table.orderId),
    uniqueIndex('invoices_tenant_order_current_uidx')
      .on(table.tenantId, table.orderId)
      .where(sql`${table.status} <> 'failed'`),
  ],
);

export const invoiceEvents = pgTable(
  'invoice_events',
  {
    sequence: bigserial('sequence', { mode: 'number' }).primaryKey(),
    id: text('id').notNull().unique(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'restrict' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    type: text('type', {
      enum: [
        'requested',
        'provider_created',
        'billing_corrected',
        'issued',
        'delivered',
        'failed',
        'skipped',
        'refreshed',
        'frozen',
        'session_opened',
        'send_started',
        'submitted',
        'correlated',
        'processing',
        'upo_stored',
        'numbering_conflict',
      ],
    }).notNull(),
    error: text('error'),
    meta: jsonb('meta').$type<InvoiceEvent['meta']>().notNull().default({}),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    index('invoice_events_tenant_order_occurred_idx').on(
      table.tenantId,
      table.orderId,
      table.occurredAt,
      table.sequence,
    ),
  ],
);

export const ksefNumberSequences = pgTable(
  'ksef_number_sequences',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    invoiceType: text('invoice_type', { enum: ['VAT', 'VAT_TEST'] }).notNull(),
    year: integer('year').notNull(),
    nextValue: integer('next_value').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('ksef_number_sequences_tenant_type_year_uidx')
      .on(table.tenantId, table.invoiceType, table.year),
  ],
);

export const ksefInvoiceSeries = pgTable(
  'ksef_invoice_series',
  {
    series: text('series').primaryKey(),
    tenantId: text('tenant_id')
      .unique('ksef_invoice_series_tenant_id_key')
      .references(() => tenants.id, { onDelete: 'set null' }),
    reservedAt: text('reserved_at').notNull(),
    reservedByUserId: text('reserved_by_user_id').notNull(),
  },
  (table) => [
    check('ksef_invoice_series_series_check', sql`${table.series} ~ '^[A-Z0-9]{1,12}$'`),
  ],
);

export const orderVatDecisions = pgTable(
  'order_vat_decisions',
  {
    orderId: text('order_id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    mode: text('mode', { enum: ['live', 'test'] }).notNull(),
    status: text('status', { enum: ['decided', 'manual', 'pending'] }).notNull(),
    taxYear: integer('tax_year').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'string' }).notNull(),
    thresholdNetPlnCents: bigint('threshold_net_pln_cents', { mode: 'number' }),
    thresholdExceeded: boolean('threshold_exceeded').notNull().default(false),
    domestic: boolean('domestic').notNull(),
    businessBuyer: boolean('business_buyer').notNull(),
    decision: jsonb('decision').notNull(),
    sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'order_vat_decisions_tenant_order_fk',
      columns: [table.tenantId, table.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
    index('order_vat_decisions_tenant_mode_year_idx').on(table.tenantId, table.mode, table.taxYear, table.sequence),
    check('order_vat_decisions_mode_check', sql`${table.mode} IN ('live', 'test')`),
    check('order_vat_decisions_status_check', sql`${table.status} IN ('decided', 'manual', 'pending')`),
    check('order_vat_decisions_decision_object_check', sql`jsonb_typeof(${table.decision}) = 'object'`),
    check('order_vat_decisions_threshold_check', sql`${table.thresholdNetPlnCents} IS NULL OR ${table.thresholdNetPlnCents} >= 0`),
    check('order_vat_decisions_pending_check', sql`(${table.status} = 'pending') = (${table.thresholdNetPlnCents} IS NULL)`),
  ],
);

export const ksefNumberAllocations = pgTable(
  'ksef_number_allocations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    invoiceType: text('invoice_type', { enum: ['VAT', 'VAT_TEST'] }).notNull(),
    year: integer('year').notNull(),
    sequence: integer('sequence').notNull(),
    p2: text('p2').notNull(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    allocatedAt: text('allocated_at').notNull(),
  },
  (table) => [
    uniqueIndex('ksef_number_allocations_tenant_type_sequence_uidx')
      .on(table.tenantId, table.invoiceType, table.year, table.sequence),
    uniqueIndex('ksef_number_allocations_tenant_type_p2_uidx')
      .on(table.tenantId, table.invoiceType, table.p2),
    uniqueIndex('ksef_number_allocations_tenant_order_uidx')
      .on(table.tenantId, table.orderId),
  ],
);

export const fiscalArtifacts = pgTable(
  'fiscal_artifacts',
  {
    key: text('key').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: ['fa3', 'upo'] }).notNull(),
    content: text('content').notNull(),
    sha256: text('sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('fiscal_artifacts_tenant_invoice_kind_uidx')
      .on(table.tenantId, table.invoiceId, table.kind),
  ],
);

export const ksefSubmissionJobs = pgTable(
  'ksef_submission_jobs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull(),
    lockedAt: text('locked_at'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('ksef_submission_jobs_invoice_uidx').on(table.invoiceId),
    index('ksef_submission_jobs_dispatch_idx').on(table.status, table.nextAttemptAt),
    uniqueIndex('ksef_submission_jobs_one_running_per_tenant_uidx')
      .on(table.tenantId)
      .where(sql`${table.status} = 'running'`),
  ],
);

export const checkoutConsentJobs = pgTable(
  'checkout_consent_jobs',
  {
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    checkoutSessionId: text('checkout_session_id').notNull(),
    webhookEventId: text('webhook_event_id').notNull(),
    captureId: text('capture_id').notNull(),
    email: text('email').notNull(),
    orderId: text('order_id').notNull().references(() => orders.id, { onDelete: 'restrict' }),
    productId: text('product_id').notNull(),
    reason: text('reason').notNull(),
    createdAt: text('created_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.checkoutSessionId] })],
);

export const autoInvoiceJobs = pgTable(
  'auto_invoice_jobs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    webhookEventId: text('webhook_event_id').notNull(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['queued', 'running', 'completed'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'string' }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    uniqueIndex('auto_invoice_jobs_webhook_event_uidx').on(table.webhookEventId),
    index('auto_invoice_jobs_dispatch_idx').on(table.status, table.nextAttemptAt),
    check('auto_invoice_jobs_status_check', sql`${table.status} IN ('queued', 'running', 'completed')`),
  ],
);

export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupons.id, { onDelete: 'restrict' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    memberId: text('member_id').notNull(),
    email: text('email').notNull(),
    discountCents: integer('discount_cents').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'coupon_redemptions_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    uniqueIndex('coupon_redemptions_order_uidx').on(table.orderId),
    index('coupon_redemptions_tenant_coupon_created_idx').on(
      table.tenantId,
      table.couponId,
      table.createdAt.desc(),
      table.id,
    ),
    index('coupon_redemptions_tenant_coupon_member_idx').on(
      table.tenantId,
      table.couponId,
      table.memberId,
    ),
  ],
);

export const couponRedemptionEvents = pgTable(
  'coupon_redemption_events',
  {
    id: text('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    redemptionId: text('redemption_id')
      .notNull()
      .references(() => couponRedemptions.id, { onDelete: 'restrict' }),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupons.id, { onDelete: 'restrict' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    type: text('type', { enum: ['redeemed'] }).notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    index('coupon_redemption_events_tenant_redemption_occurred_idx').on(
      table.tenantId,
      table.redemptionId,
      table.occurredAt,
      table.sequence,
    ),
  ],
);

export const couponCheckoutSessions = pgTable(
  'coupon_checkout_sessions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupons.id, { onDelete: 'restrict' }),
    providerSessionId: text('provider_session_id'),
    memberEmail: text('member_email'),
    productId: text('product_id').notNull(),
    priceId: text('price_id').references(() => productPrices.id, { onDelete: 'set null' }),
    originalCents: integer('original_cents').notNull(),
    discountCents: integer('discount_cents').notNull(),
    finalCents: integer('final_cents').notNull(),
    currency: text('currency').notNull(),
    startedAt: text('started_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'coupon_checkout_sessions_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    index('coupon_checkout_sessions_tenant_coupon_started_idx').on(
      table.tenantId,
      table.couponId,
      table.startedAt.desc(),
      table.id,
    ),
  ],
);

export const productPriceHistory = pgTable(
  'product_price_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    productId: text('product_id').notNull(),
    priceId: text('price_id').references(() => productPrices.id, { onDelete: 'set null' }),
    amountCents: integer('amount_cents').notNull(),
    effectiveFrom: text('effective_from').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'product_price_history_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    index('product_price_history_lookup_idx').on(
      table.tenantId,
      table.productId,
      table.priceId,
      table.effectiveFrom.desc(),
    ),
  ],
);

export const memberSubscriptions = pgTable(
  'member_subscriptions',
  {
    mode: text('mode', { enum: ['live', 'test'] }).notNull().default('live'),
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    productId: text('product_id').notNull(),
    priceId: text('price_id')
      .notNull()
      .references(() => productPrices.id, { onDelete: 'restrict' }),
    provider: text('provider', { enum: ['stripe', 'simulated'] }).notNull(),
    providerSubscriptionId: text('provider_subscription_id'),
    status: text('status', { enum: ['active', 'past_due', 'canceled'] }).notNull(),
    currentPeriodEnd: text('current_period_end').notNull(),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    couponId: text('coupon_id').references(() => coupons.id, { onDelete: 'set null' }),
    couponDiscountCents: integer('coupon_discount_cents').notNull().default(0),
    couponRecurringDuration: text('coupon_recurring_duration', {
      enum: ['first_invoice', 'forever'],
    }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'member_subscriptions_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'member_subscriptions_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    index('member_subscriptions_tenantId_idx').on(table.tenantId),
    index('member_subscriptions_tenant_member_idx').on(table.tenantId, table.memberId),
    uniqueIndex('member_subscriptions_provider_sub_uidx')
      .on(table.tenantId, table.providerSubscriptionId)
      .where(sql`${table.providerSubscriptionId} is not null`),
  ],
);

export const providerCustomerOwners = pgTable(
  'provider_customer_owners',
  {
    provider: text('provider', { enum: ['stripe'] }).notNull(),
    customerId: text('customer_id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'provider_customer_owners_pkey', columns: [table.provider, table.customerId] }),
    foreignKey({
      name: 'provider_customer_owners_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    index('provider_customer_owners_tenant_idx').on(table.tenantId),
    check('provider_customer_owners_provider_check', sql`${table.provider} IN ('stripe')`),
  ],
);

export const productGrants = pgTable(
  'product_grants',
  {
    mode: text('mode', { enum: ['live', 'test'] }).notNull().default('live'),
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    productId: text('product_id').notNull(),
    source: text('source', { enum: ['simulated', 'manual', 'stripe', 'import'] }).notNull(),
    startsAt: text('starts_at')
      .notNull()
      .default(sql`to_char((now() at time zone 'utc'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`),
    expiresAt: text('expires_at'),
    legacyId: text('legacy_id'),
    eventRevision: integer('event_revision').notNull().default(0),
    transferredFromMemberId: text('transferred_from_member_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'product_grants_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'product_grants_tenant_product_fk',
      columns: [table.tenantId, table.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    index('product_grants_tenantId_idx').on(table.tenantId),
    index('product_grants_memberId_idx').on(table.memberId),
    uniqueIndex('product_grants_tenant_member_product_mode_uidx').on(
      table.tenantId,
      table.memberId,
      table.productId,
      table.mode,
    ),
    // Predates the mode column; a follow-up, owner-reviewed contraction migration retires it.
    uniqueIndex('product_grants_tenant_member_product_uidx').on(
      table.tenantId,
      table.memberId,
      table.productId,
    ),
    uniqueIndex('product_grants_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const tenantApiKeys = pgTable(
  'tenant_api_keys',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: jsonb('scopes').$type<TenantApiKeyScope[]>(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('tenant_api_keys_tenantId_idx').on(table.tenantId),
    uniqueIndex('tenant_api_keys_key_hash_uidx').on(table.keyHash),
  ],
);

export const shopManagementKeys = pgTable(
  'shop_management_keys',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull(),
    mode: text('mode', { enum: ['direct', 'propose'] }).notNull().default('direct'),
    purpose: text('purpose', { enum: ['purchase-smoke'] }),
    purposeExpiresAt: text('purpose_expires_at'),
    issuedByUserId: text('issued_by_user_id').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('shop_management_keys_tenant_id_idx').on(table.tenantId),
    uniqueIndex('shop_management_keys_key_hash_uidx').on(table.keyHash),
    check(
      'shop_management_keys_scopes_check',
      sql`jsonb_typeof(${table.scopes}) = 'array' AND ${table.scopes} <> '[]'::jsonb AND ${table.scopes} <@ '["shop:catalog:read", "shop:catalog:write", "shop:orders:read", "shop:fulfilment:write", "shop:settings:read", "shop:settings:write", "shop:integrations:read", "shop:integrations:write", "shop:courses:read", "shop:courses:write", "shop:coupons:read", "shop:coupons:write"]'::jsonb`,
    ),
    check('shop_management_keys_purchase_smoke_check', sql`(${table.purpose} IS NULL AND ${table.purposeExpiresAt} IS NULL) OR (${table.purpose} = 'purchase-smoke' AND ${table.purposeExpiresAt} IS NOT NULL AND ${table.tenantId} = 'tenant-acme' AND ${table.mode} = 'direct' AND ${table.scopes} = '["shop:catalog:read"]'::jsonb AND ${table.expiresAt} = '1970-01-01T00:00:00.000Z')`),
    check('shop_management_keys_mode_check', sql`${table.mode} IN ('direct', 'propose')`),
    check(
      'shop_management_keys_propose_scopes_check',
      sql`${table.mode} <> 'propose' OR NOT (${table.scopes} ? 'shop:fulfilment:write' OR (${table.scopes} ? 'shop:integrations:read' AND ${table.scopes} ? 'shop:integrations:write'))`,
    ),
    check(
      'shop_management_keys_propose_read_scopes_check',
      sql`${table.mode} <> 'propose' OR ((NOT ${table.scopes} ? 'shop:catalog:write' OR ${table.scopes} ? 'shop:catalog:read') AND (NOT ${table.scopes} ? 'shop:settings:write' OR ${table.scopes} ? 'shop:settings:read') AND (NOT ${table.scopes} ? 'shop:courses:write' OR ${table.scopes} ? 'shop:courses:read') AND (NOT ${table.scopes} ? 'shop:coupons:write' OR (${table.scopes} ? 'shop:coupons:read' AND ${table.scopes} ? 'shop:catalog:read')))`,
    ),
    check(
      'shop_management_keys_direct_courses_write_check',
      sql`${table.mode} <> 'direct' OR NOT (${table.scopes} ? 'shop:courses:write')`,
    ),
    check(
      'shop_management_keys_direct_coupons_write_check',
      sql`${table.mode} <> 'direct' OR NOT (${table.scopes} ? 'shop:coupons:write')`,
    ),
  ],
);

export const shopManagementKeyRateLimitBuckets = pgTable(
  'shop_management_key_rate_limit_buckets',
  {
    apiKeyId: text('api_key_id').notNull().references(() => shopManagementKeys.id, { onDelete: 'cascade' }),
    period: text('period', { enum: ['minute', 'day'] }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true, mode: 'string' }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.apiKeyId, table.period] }),
    check('shop_management_key_rate_limit_buckets_period_check', sql`${table.period} IN ('minute', 'day')`),
  ],
);

export const shopManagementKeyEvents = pgTable(
  'shop_management_key_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    apiKeyId: text('api_key_id').notNull(),
    kind: text('kind', { enum: ['created', 'revoked', 'purged', 'request'] }).notNull(),
    actorUserId: text('actor_user_id').notNull(),
    method: text('method', { enum: ['POST', 'PUT', 'PATCH', 'DELETE'] }),
    route: text('route'),
    resourceId: text('resource_id'),
    at: text('at').notNull(),
  },
  (table) => [
    index('shop_management_key_events_tenant_at_idx').on(table.tenantId, table.at),
    index('shop_management_key_events_tenant_key_at_idx').on(table.tenantId, table.apiKeyId, table.at),
    check('shop_management_key_events_kind_check', sql`${table.kind} IN ('created', 'revoked', 'purged', 'request')`),
    check('shop_management_key_events_method_check', sql`${table.method} IN ('POST', 'PUT', 'PATCH', 'DELETE')`),
    check('shop_management_key_events_resource_id_length_check', sql`char_length(${table.resourceId}) <= 200`),
    check('shop_management_key_events_resource_id_pattern_check', sql`${table.resourceId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'`),
    check(
      'shop_management_key_events_shape_check',
      sql`(${table.kind} = 'request' AND ${table.method} IS NOT NULL AND ${table.route} IS NOT NULL) OR (${table.kind} <> 'request' AND ${table.method} IS NULL AND ${table.route} IS NULL AND ${table.resourceId} IS NULL)`,
    ),
  ],
);

export const applicationKeys = pgTable(
  'application_keys',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: jsonb('scopes').$type<ApplicationKeyScope[]>().notNull(),
    productIds: jsonb('product_ids').$type<string[]>(),
    issuedByUserId: text('issued_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    index('application_keys_tenant_created_id_idx').on(table.tenantId, table.createdAt, table.id),
    uniqueIndex('application_keys_key_hash_uidx').on(table.keyHash),
    check(
      'application_keys_scopes_check',
      sql`jsonb_typeof(${table.scopes}) = 'array' AND ${table.scopes} ? 'entitlements:check' AND ${table.scopes} <@ '["entitlements:check", "entitlements:members:read"]'::jsonb`,
    ),
    check(
      'application_keys_product_ids_check',
      sql`${table.productIds} IS NULL OR (jsonb_typeof(${table.productIds}) = 'array' AND jsonb_array_length(${table.productIds}) BETWEEN 1 AND 50)`,
    ),
  ],
);

export const applicationKeyRateLimitBuckets = pgTable(
  'application_key_rate_limit_buckets',
  {
    apiKeyId: text('api_key_id').notNull().references(() => applicationKeys.id, { onDelete: 'cascade' }),
    period: text('period', { enum: ['minute', 'day'] }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true, mode: 'string' }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.apiKeyId, table.period] }),
    check('application_key_rate_limit_buckets_period_check', sql`${table.period} IN ('minute', 'day')`),
  ],
);

export const importAuditEvents = pgTable(
  'import_audit_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    apiKeyId: text('api_key_id')
      .notNull()
      .references(() => tenantApiKeys.id, { onDelete: 'no action' }),
    kind: text('kind', {
      enum: ['course', 'module', 'lesson', 'product', 'member', 'grant', 'progress', 'redirect'],
    }).notNull(),
    importKey: text('import_key').notNull(),
    resourceId: text('resource_id').notNull(),
    action: text('action', {
      enum: ['created', 'updated', 'unchanged', 'credential_created'],
    }).notNull(),
    payloadHash: text('payload_hash').notNull(),
    at: text('at').notNull(),
  },
  (table) => [
    index('import_audit_events_tenant_api_key_at_idx').on(
      table.tenantId,
      table.apiKeyId,
      table.at,
    ),
    index('import_audit_events_tenant_kind_import_key_at_idx').on(
      table.tenantId,
      table.kind,
      table.importKey,
      table.at,
    ),
  ],
);

export const tenantSecrets = pgTable(
  'tenant_secrets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    ciphertext: text('ciphertext').notNull(),
    iv: text('iv').notNull(),
    authTag: text('auth_tag').notNull(),
    maskedPreview: text('masked_preview').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('tenant_secrets_tenantId_idx').on(table.tenantId),
    uniqueIndex('tenant_secrets_tenant_key_uidx').on(table.tenantId, table.key),
  ],
);

export const tenantConfigSources = pgTable(
  'tenant_config_sources',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    configGroup: text('config_group', {
      enum: ['payments_live', 'payments_test', 'invoicing', 'email_transport', 'telemetry', 'shipping_carrier', 'shipping_furgonetka', 'storage'],
    }).notNull(),
    source: text('source', { enum: ['organization'] }).notNull(),
    subfolder: text('subfolder'),
    updatedAt: text('updated_at').notNull(),
    updatedByUserId: text('updated_by_user_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.configGroup] }),
    check(
      'tenant_config_sources_config_group_check',
      sql`${table.configGroup} IN ('payments_live', 'payments_test', 'invoicing', 'email_transport', 'telemetry', 'shipping_carrier', 'shipping_furgonetka', 'storage')`,
    ),
    check('tenant_config_sources_source_check', sql`${table.source} = 'organization'`),
    check(
      'tenant_config_sources_subfolder_check',
      sql`${table.subfolder} IS NULL OR (
        ${table.configGroup} = 'storage'
        AND length(${table.subfolder}) <= 128
        AND ${table.subfolder} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}(/[A-Za-z0-9][A-Za-z0-9._-]{0,62}){0,3}$'
        AND position('..' in ${table.subfolder}) = 0
        AND ${table.subfolder} !~* '(^|/)workspaces(/|$)'
      )`,
    ),
  ],
);

export const processedPaymentEvents = pgTable(
  'processed_events',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    objectId: text('object_id').notNull(),
    processedAt: text('processed_at').notNull(),
    status: text('status').notNull().default('processed'),
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'string' }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true, mode: 'string' }),
    workerId: text('worker_id'),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('processed_events_tenantId_idx').on(table.tenantId),
    uniqueIndex('processed_events_fulfillment_uidx')
      .on(table.tenantId, table.objectId, table.type)
      .where(sql`${table.type} in ('checkout.session.completed', 'invoice.paid')`),
    index('processed_events_lease_idx').on(table.status, table.leaseExpiresAt),
  ],
);

export const memberErasureRequests = pgTable(
  'member_erasure_requests',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    status: text('status', { enum: ['open', 'cancelled', 'completed', 'rejected'] }).notNull(),
    reason: text('reason'),
    requestedAt: timestamp('requested_at', { withTimezone: true, mode: 'string' }).notNull(),
    dueAt: timestamp('due_at', { withTimezone: true, mode: 'string' }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
    resolvedByUserId: text('resolved_by_user_id'),
    resolutionNote: text('resolution_note'),
  },
  (table) => [
    foreignKey({
      name: 'member_erasure_requests_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('cascade'),
    uniqueIndex('member_erasure_requests_open_uidx')
      .on(table.tenantId, table.memberId)
      .where(sql`${table.status} = 'open'`),
    index('member_erasure_requests_tenant_status_idx').on(
      table.tenantId,
      table.status,
      table.requestedAt,
    ),
  ],
);

export const memberErasureRequestEvents = pgTable(
  'member_erasure_request_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    requestId: text('request_id')
      .notNull()
      .references(() => memberErasureRequests.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['requested', 'cancelled', 'completed', 'rejected'] }).notNull(),
    actorUserId: text('actor_user_id'),
    meta: jsonb('meta'),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    index('member_erasure_request_events_request_idx').on(
      table.tenantId,
      table.requestId,
      table.occurredAt,
    ),
  ],
);

export const checkoutConsentCaptures = pgTable(
  'checkout_consent_captures',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    capture: jsonb('capture').$type<CheckoutConsentCapture>().notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('checkout_consent_captures_tenant_created_idx').on(table.tenantId, table.createdAt)],
);

export const courses = pgTable(
  'courses',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    imageUrl: text('image_url'),
    salesUrl: text('sales_url'),
    moduleOrder: jsonb('module_order').$type<string[]>().notNull().default([]),
    publiclyVisible: boolean('publicly_visible').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'string' }),
    legacyId: text('legacy_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('courses_tenantId_idx').on(table.tenantId),
    uniqueIndex('courses_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const courseModules = pgTable(
  'course_modules',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    courseIds: jsonb('course_ids').$type<string[]>().notNull().default([]),
    title: text('title').notNull(),
    prefix: text('prefix'),
    chapters: jsonb('chapters').$type<Chapter[]>().notNull().default([]),
    legacyId: text('legacy_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('course_modules_tenantId_idx').on(table.tenantId),
    uniqueIndex('course_modules_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const courseLessons = pgTable(
  'course_lessons',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isPreview: boolean('is_preview').notNull().default(false),
    contents: jsonb('contents').$type<LessonBlock[]>().notNull().default([]),
    durationMinutes: integer('duration_minutes'),
    legacyId: text('legacy_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    index('course_lessons_tenantId_idx').on(table.tenantId),
    uniqueIndex('course_lessons_tenant_legacy_uidx')
      .on(table.tenantId, table.legacyId)
      .where(sql`${table.legacyId} is not null`),
  ],
);

export const lessonAttachments = pgTable(
  'lesson_attachments',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    lessonId: text('lesson_id').notNull(),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageKey: text('storage_key').notNull(),
    status: text('status', { enum: ['pending', 'ready'] }).notNull().default('pending'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'lesson_attachments_tenant_lesson_fk',
      columns: [table.tenantId, table.lessonId],
      foreignColumns: [courseLessons.tenantId, courseLessons.id],
    }).onDelete('cascade'),
    index('lesson_attachments_tenant_lesson_idx').on(table.tenantId, table.lessonId),
    uniqueIndex('lesson_attachments_tenant_storage_key_uidx').on(table.tenantId, table.storageKey),
  ],
);

export const memberCourseProgress = pgTable(
  'member_course_progress',
  {
    id: text('id').notNull(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    courseId: text('course_id').notNull(),
    lastViewedLessonId: text('last_viewed_lesson_id'),
    lastViewedModuleId: text('last_viewed_module_id'),
    lastViewedChapterId: text('last_viewed_chapter_id'),
    completedLessonIds: jsonb('completed_lesson_ids').$type<string[]>().notNull().default([]),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.id] }),
    foreignKey({
      name: 'member_course_progress_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'member_course_progress_tenant_course_fk',
      columns: [table.tenantId, table.courseId],
      foreignColumns: [courses.tenantId, courses.id],
    }).onDelete('cascade'),
    index('member_course_progress_tenantId_idx').on(table.tenantId),
    index('member_course_progress_memberId_idx').on(table.memberId),
    uniqueIndex('member_course_progress_tenant_member_course_uidx').on(
      table.tenantId,
      table.memberId,
      table.courseId,
    ),
  ],
);

export const posts = pgTable(
  'posts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    contextKind: text('context_kind', { enum: ['lesson', 'space'] }).notNull(),
    contextId: text('context_id').notNull(),
    parentPostId: text('parent_post_id'),
    rootPostId: text('root_post_id').notNull(),
    authorUserId: text('author_user_id').notNull(),
    authorDisplay: text('author_display').notNull(),
    authorIsStaff: boolean('author_is_staff').notNull().default(false),
    body: text('body').notNull(),
    bodyFormat: text('body_format', { enum: ['plain', 'markdown'] }).notNull().default('plain'),
    createdAt: text('created_at').notNull(),
    editedAt: text('edited_at'),
    deletedAt: text('deleted_at'),
    deletedBy: text('deleted_by', { enum: ['author', 'moderator'] }),
    deletedByUserId: text('deleted_by_user_id'),
    pinnedAt: text('pinned_at'),
  },
  (table) => [
    index('posts_tenant_context_created_idx').on(
      table.tenantId,
      table.contextKind,
      table.contextId,
      table.createdAt,
    ),
    index('posts_tenant_root_idx').on(table.tenantId, table.rootPostId),
    index('posts_tenant_context_pinned_idx')
      .on(table.tenantId, table.contextKind, table.contextId, table.pinnedAt.desc())
      .where(sql`${table.pinnedAt} is not null`),
  ],
);

export const postReports = pgTable(
  'post_reports',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    postId: text('post_id').notNull().references(() => posts.id, { onDelete: 'cascade' }),
    reporterUserId: text('reporter_user_id'),
    reporterDisplay: text('reporter_display'),
    source: text('source', { enum: ['member', 'heuristic'] }).notNull(),
    reason: text('reason', { enum: ['spam', 'harassment', 'off-topic', 'illegal', 'other'] }).notNull(),
    note: text('note'),
    signals: jsonb('signals').$type<HeuristicSignal[]>(),
    status: text('status', { enum: ['open', 'dismissed', 'resolved'] }).notNull(),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
    resolvedByUserId: text('resolved_by_user_id'),
  },
  (table) => [
    uniqueIndex('post_reports_tenant_post_reporter_uidx')
      .on(table.tenantId, table.postId, table.reporterUserId)
      .where(sql`${table.reporterUserId} is not null`),
    uniqueIndex('post_reports_tenant_post_heuristic_uidx')
      .on(table.tenantId, table.postId)
      .where(sql`${table.source} = 'heuristic'`),
    index('post_reports_tenant_status_created_idx')
      .on(table.tenantId, table.status, table.createdAt.desc(), table.id),
  ],
);

export const postReportEvents = pgTable(
  'post_report_events',
  {
    id: text('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    reportId: text('report_id').notNull().references(() => postReports.id, { onDelete: 'restrict' }),
    postId: text('post_id').notNull(),
    type: text('type', { enum: ['opened', 'dismissed', 'post_removed'] }).notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    index('post_report_events_tenant_report_occurred_idx')
      .on(table.tenantId, table.reportId, table.occurredAt, table.sequence),
  ],
);

export const spaces = pgTable(
  'spaces',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    visibility: text('visibility', { enum: ['members', 'product'] }).notNull(),
    productIds: jsonb('product_ids').$type<string[]>().notNull().default([]),
    publicReadOnly: boolean('public_read_only').notNull().default(false),
    position: integer('position').notNull().default(0),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('spaces_tenantId_idx').on(table.tenantId),
    uniqueIndex('spaces_tenant_slug_uidx').on(table.tenantId, table.slug),
  ],
);

export const postReactions = pgTable(
  'post_reactions',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    postId: text('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    emoji: text('emoji').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('post_reactions_tenant_post_idx').on(table.tenantId, table.postId),
    uniqueIndex('post_reactions_post_user_emoji_uidx').on(table.postId, table.userId, table.emoji),
  ],
);

export const spaceSubscriptions = pgTable(
  'space_subscriptions',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('space_subscriptions_tenant_space_idx').on(table.tenantId, table.spaceId),
    uniqueIndex('space_subscriptions_tenant_user_space_uidx').on(
      table.tenantId,
      table.userId,
      table.spaceId,
    ),
  ],
);

export const spaceSeenMarks = pgTable(
  'space_seen_marks',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    seenAt: text('seen_at').notNull(),
  },
  (table) => [
    uniqueIndex('space_seen_marks_tenant_user_space_uidx').on(
      table.tenantId,
      table.userId,
      table.spaceId,
    ),
  ],
);

export const spaceEvents = pgTable(
  'space_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    spaceId: text('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    startsAt: text('starts_at').notNull(),
    endsAt: text('ends_at').notNull(),
    location: text('location'),
    url: text('url'),
    liveEmbedUrl: text('live_embed_url'),
    replayUrl: text('replay_url'),
    discussionRootPostId: text('discussion_root_post_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at'),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    index('space_events_tenant_space_starts_idx').on(table.tenantId, table.spaceId, table.startsAt),
    index('space_events_tenant_starts_idx').on(table.tenantId, table.startsAt),
  ],
);

export const spaceEventRsvps = pgTable(
  'space_event_rsvps',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    eventId: text('event_id')
      .notNull()
      .references(() => spaceEvents.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    status: text('status', { enum: ['going', 'not-going'] }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('space_event_rsvps_tenant_event_idx').on(table.tenantId, table.eventId),
    uniqueIndex('space_event_rsvps_tenant_event_user_uidx').on(
      table.tenantId,
      table.eventId,
      table.userId,
    ),
  ],
);

export const threadSubscriptions = pgTable(
  'thread_subscriptions',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    rootPostId: text('root_post_id').notNull(),
    createdAt: text('created_at').notNull(),
    mutedAt: text('muted_at'),
  },
  (table) => [
    index('thread_subscriptions_tenant_root_idx').on(table.tenantId, table.rootPostId),
    uniqueIndex('thread_subscriptions_tenant_user_root_uidx').on(
      table.tenantId,
      table.userId,
      table.rootPostId,
    ),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    recipientUserId: text('recipient_user_id').notNull(),
    kind: text('kind', {
      enum: [
        'thread-reply',
        'space-post',
        'lesson-question',
        'dm-message',
        'dm-report',
        'space-event',
        'tenant-domain-verified',
        'tenant-domain-error',
        'change-proposal',
      ],
    }).notNull(),
    payload: jsonb('payload').notNull(),
    sourceKey: text('source_key'),
    readAt: text('read_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('notifications_tenant_recipient_read_created_idx').on(
      table.tenantId,
      table.recipientUserId,
      table.readAt,
      table.createdAt.desc(),
    ),
    uniqueIndex('notifications_tenant_recipient_source_uidx')
      .on(table.tenantId, table.recipientUserId, table.sourceKey)
      .where(sql`${table.sourceKey} is not null`),
  ],
);

export const notificationFanoutJobs = pgTable(
  'notification_fanout_jobs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['space-post', 'thread-reply', 'space-event', 'lesson-question'] }).notNull(),
    sourceKey: text('source_key').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['pending', 'completed', 'failed'] }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    cursorUserId: text('cursor_user_id'),
    nextAttemptAt: text('next_attempt_at').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('notification_fanout_jobs_tenant_source_uidx').on(table.tenantId, table.sourceKey),
    index('notification_fanout_jobs_due_idx').on(table.status, table.nextAttemptAt),
  ],
);

export const dmConversations = pgTable(
  'dm_conversations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    participantLowUserId: text('participant_low_user_id').notNull(),
    participantHighUserId: text('participant_high_user_id').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: text('created_at').notNull(),
    lastMessageId: text('last_message_id'),
    lastMessageAt: text('last_message_at').notNull(),
    lastMessageSnippet: text('last_message_snippet').notNull(),
    lastMessageSenderUserId: text('last_message_sender_user_id').notNull(),
  },
  (table) => [
    uniqueIndex('dm_conversations_tenant_pair_uidx').on(
      table.tenantId,
      table.participantLowUserId,
      table.participantHighUserId,
    ),
    index('dm_conversations_tenant_last_message_idx').on(
      table.tenantId,
      table.lastMessageAt.desc(),
    ),
    index('dm_conversations_tenant_participant_low_idx').on(
      table.tenantId,
      table.participantLowUserId,
    ),
    index('dm_conversations_tenant_participant_high_idx').on(
      table.tenantId,
      table.participantHighUserId,
    ),
    index('dm_conversations_tenant_creator_created_idx').on(
      table.tenantId,
      table.createdByUserId,
      table.createdAt,
    ),
  ],
);

export const dmMessages = pgTable(
  'dm_messages',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => dmConversations.id, { onDelete: 'cascade' }),
    senderUserId: text('sender_user_id').notNull(),
    body: text('body').notNull(),
    bodyFormat: text('body_format', { enum: ['plain', 'markdown'] }).notNull().default('plain'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('dm_messages_tenant_conversation_created_idx').on(
      table.tenantId,
      table.conversationId,
      table.createdAt,
    ),
    index('dm_messages_tenant_sender_created_idx').on(
      table.tenantId,
      table.senderUserId,
      table.createdAt,
    ),
  ],
);

export const memberBlocks = pgTable(
  'member_blocks',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    blockerUserId: text('blocker_user_id').notNull(),
    blockedUserId: text('blocked_user_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('member_blocks_tenant_blocker_blocked_uidx').on(
      table.tenantId,
      table.blockerUserId,
      table.blockedUserId,
    ),
    index('member_blocks_tenant_blocked_idx').on(table.tenantId, table.blockedUserId),
  ],
);

export const dmReports = pgTable(
  'dm_reports',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => dmConversations.id, { onDelete: 'cascade' }),
    reporterUserId: text('reporter_user_id').notNull(),
    reporterDisplay: text('reporter_display').notNull(),
    reportedUserId: text('reported_user_id').notNull(),
    reportedDisplay: text('reported_display').notNull(),
    reason: text('reason', { enum: ['spam', 'harassment', 'illegal', 'other'] }).notNull(),
    snapshot: jsonb('snapshot').$type<DmReportMessage[]>().notNull(),
    status: text('status', { enum: ['open', 'resolved'] }).notNull(),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
    resolvedByUserId: text('resolved_by_user_id'),
  },
  (table) => [
    uniqueIndex('dm_reports_tenant_conversation_reporter_open_uidx')
      .on(table.tenantId, table.conversationId, table.reporterUserId)
      .where(sql`${table.status} = 'open'`),
    index('dm_reports_tenant_status_created_idx')
      .on(table.tenantId, table.status, table.createdAt.desc(), table.id.desc()),
  ],
);

export const dmConversationStates = pgTable(
  'dm_conversation_states',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => dmConversations.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    lastReadAt: text('last_read_at').notNull(),
  },
  (table) => [
    uniqueIndex('dm_conversation_states_tenant_conversation_user_uidx').on(
      table.tenantId,
      table.conversationId,
      table.userId,
    ),
  ],
);

export const entityVersions = pgTable(
  'entity_versions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    entityKind: text('entity_kind', {
      enum: ['course', 'course_module', 'course_lesson', 'product'],
    }).notNull(),
    entityId: text('entity_id').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by'),
    editionNumber: text('edition_number'),
    editionNote: text('edition_note'),
    editionMarkedAt: text('edition_marked_at'),
  },
  (table) => [
    uniqueIndex('entity_versions_lesson_edition_uidx').on(table.tenantId, table.entityId, table.editionNumber)
      .where(sql`${table.entityKind} = 'course_lesson' and ${table.editionNumber} is not null`),
    index('entity_versions_tenant_entity_created_idx').on(
      table.tenantId,
      table.entityKind,
      table.entityId,
      table.createdAt.desc(),
    ),
  ],
);

export const devMagicLinks = pgTable('dev_magic_links', {
  email: text('email').primaryKey(),
  url: text('url').notNull(),
  token: text('token').notNull(),
  createdAt: text('created_at').notNull(),
});

export const devEmails = pgTable('dev_emails', {
  to: text('to').primaryKey(),
  subject: text('subject').notNull(),
  html: text('html').notNull(),
  text: text('text').notNull(),
  headers: jsonb('headers').$type<Record<string, string>>().notNull().default({}),
  messageId: text('message_id'),
  createdAt: text('created_at').notNull(),
});

export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    to: text('to').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['queued', 'sending', 'sent', 'failed'] }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
    sesMessageId: text('ses_message_id'),
    transport: text('transport', { enum: ['tenant-ses', 'smtp', 'resend', 'platform'] }),
    deliveryStatus: text('delivery_status', { enum: ['delivered', 'bounced', 'complained'] }),
    deliveryOccurredAt: timestamp('delivery_occurred_at', { withTimezone: true, mode: 'string' }),
    sourceApp: text('source_app'),
    tenantTransportRequired: boolean('tenant_transport_required').notNull().default(false),
    ownerMemberId: text('owner_member_id'),
    ownerContactId: text('owner_contact_id'),
    ownerRecordedAt: timestamp('owner_recorded_at', { withTimezone: true, mode: 'string' }),
    redactedAt: timestamp('redacted_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    foreignKey({
      name: 'email_outbox_tenant_owner_member_fk',
      columns: [table.tenantId, table.ownerMemberId],
      foreignColumns: [members.tenantId, members.id],
    }),
    index('email_outbox_tenant_owner_member_created_id_idx')
      .on(table.tenantId, table.ownerMemberId, table.createdAt, table.id)
      .where(sql`${table.ownerMemberId} is not null`),
    foreignKey({
      name: 'email_outbox_tenant_owner_contact_fk',
      columns: [table.tenantId, table.ownerContactId],
      foreignColumns: [marketingContacts.tenantId, marketingContacts.id],
    }),
    index('email_outbox_tenant_owner_contact_created_id_idx')
      .on(table.tenantId, table.ownerContactId, table.createdAt, table.id)
      .where(sql`${table.ownerContactId} is not null`),
    index('email_outbox_dispatch_idx').on(table.status, table.nextAttemptAt),
    index('email_outbox_tenant_created_id_idx').on(table.tenantId, table.createdAt, table.id),
    index('email_outbox_buyer_order_timeline_idx')
      .on(table.tenantId, sql`(${buyerOrderReference(table.payload)})`, table.createdAt, table.id)
      .where(sql`(${buyerOrderReference(table.payload)}) is not null`),
    index('email_outbox_tenant_source_app_created_id_idx')
      .on(table.tenantId, table.sourceApp, table.createdAt, table.id)
      .where(sql`${table.sourceApp} is not null`),
    index('email_outbox_tenant_normalized_to_created_id_idx')
      .on(table.tenantId, sql`lower(btrim(${table.to}))`, table.createdAt, table.id),
    uniqueIndex('email_outbox_ses_message_id_uidx')
      .on(table.sesMessageId)
      .where(sql`${table.sesMessageId} is not null`),
  ],
);

export const tenantTransactionalEmailPools = pgTable('tenant_transactional_email_pools', {
  tenantId: text('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  sent: integer('sent').notNull().default(0),
  reserved: integer('reserved').notNull().default(0),
  reservedAt: timestamp('reserved_at', { withTimezone: true, mode: 'string' }),
});

export const emailEvents = pgTable(
  'email_events',
  {
    id: text('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id').notNull(),
    mailKind: text('mail_kind').$type<EmailEventMailKind>().notNull(),
    refId: text('ref_id').notNull(),
    type: text('type').$type<EmailEventType>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
    meta: jsonb('meta').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    index('email_events_tenant_ref_occurred_idx').on(table.tenantId, table.refId, table.occurredAt, table.sequence),
    index('email_events_tenant_occurred_idx').on(table.tenantId, table.occurredAt, table.sequence),
  ],
);

export const tenantDomains = pgTable(
  'tenant_domains',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    kind: text('kind', { enum: ['subdomain', 'custom'] }).notNull(),
    verified: boolean('verified').notNull().default(false),
    provider: text('provider', { enum: ['manual', 'vercel', 'dns'] }).notNull().default('manual'),
    verification: jsonb('verification').$type<DnsRecord[]>().notNull().default([]),
    records: jsonb('records').$type<DomainDnsRecord[]>().notNull().default([]),
    providerVerified: boolean('provider_verified').notNull().default(false),
    ownershipToken: text('ownership_token'),
    ownershipVerifiedAt: timestamp('ownership_verified_at', { withTimezone: true, mode: 'string' }),
    routingVerifiedAt: timestamp('routing_verified_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'string' }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true, mode: 'string' }),
    lastError: text('last_error'),
  },
  (table) => [
    uniqueIndex('tenant_domains_domain_uidx').on(table.domain),
    index('tenant_domains_expiry_idx').on(table.createdAt).where(sql`${table.kind} = 'custom' and ${table.verified} = false`),
    index('tenant_domains_pending_idx').on(table.kind, table.verified, table.lastCheckedAt),
    check('tenant_domains_dns_proofs_check', sql`
      ${table.provider} <> 'dns' OR (
        ${table.kind} = 'custom' AND ${table.ownershipToken} IS NOT NULL
        AND (${table.routingVerifiedAt} IS NULL OR ${table.ownershipVerifiedAt} IS NOT NULL)
        AND (NOT ${table.verified} OR (
          ${table.verifiedAt} IS NOT NULL AND ${table.ownershipVerifiedAt} IS NOT NULL AND ${table.routingVerifiedAt} IS NOT NULL
        ))
      )
    `),
  ],
);

export const storageCorsChecks = pgTable('storage_cors_checks', {
  tenantId: text('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'string' }).notNull(),
  results: jsonb('results').$type<StorageCorsProbeResult[]>().notNull(),
});

export const tenantRedirects = pgTable(
  'tenant_redirects',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    fromPath: text('from_path').notNull(),
    targetKind: text('target_kind', {
      enum: ['course', 'lesson', 'module-as-course', 'path'],
    }).notNull(),
    targetId: text('target_id'),
    targetPath: text('target_path').notNull(),
    targetAnchor: text('target_anchor'),
    permanent: boolean('permanent').notNull().default(false),
    locked: boolean('locked').notNull().default(false),
    hitCount: bigint('hit_count', { mode: 'number' }).notNull().default(0),
    lastHitAt: timestamp('last_hit_at', { withTimezone: true, mode: 'string' }),
    origin: text('origin', { enum: ['import', 'manual'] }).notNull().default('import'),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('tenant_redirects_tenant_from_path_uidx').on(table.tenantId, table.fromPath)],
);

export const tenantDomainEvents = pgTable(
  'tenant_domain_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    kind: text('kind')
      .$type<TenantDomainEventKind>()
      .notNull(),
    actorUserId: text('actor_user_id'),
    detail: text('detail'),
    at: timestamp('at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [index('tenant_domain_events_tenant_at_idx').on(table.tenantId, table.at, table.id)],
);

export const emailLayouts = pgTable(
  'email_layouts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    bodyHtml: text('body_html').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [uniqueIndex('email_layouts_tenant_name_uidx').on(table.tenantId, table.name)],
);

export const schedulerRuns = pgTable(
  'scheduler_runs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<SchedulerRunKind>().notNull(),
    trigger: text('trigger').$type<SchedulerRunTrigger>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    durationMs: integer('duration_ms'),
    status: text('status').$type<SchedulerRunStatus>().notNull(),
    idle: boolean('idle').notNull().default(false),
    error: text('error'),
    totals: jsonb('totals').$type<SchedulerRunTotals>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    index('scheduler_runs_started_id_idx').on(table.startedAt, table.id),
    index('scheduler_runs_kind_started_id_idx').on(table.kind, table.startedAt.desc(), table.id.desc()),
    index('scheduler_runs_status_started_idx').on(table.status, table.startedAt),
  ],
);

export const schedulerRunTenants = pgTable(
  'scheduler_run_tenants',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull().references(() => schedulerRuns.id, { onDelete: 'cascade' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    campaignsTouched: integer('campaigns_touched').notNull(),
    batchSize: integer('batch_size').notNull(),
    purged: integer('purged'),
    sent: integer('sent').notNull(),
    failed: integer('failed').notNull(),
    skipped: integer('skipped').notNull(),
    budgetComputed: integer('budget_computed').notNull(),
    budgetUsed: integer('budget_used').notNull(),
    errors: jsonb('errors').$type<string[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    uniqueIndex('scheduler_run_tenants_run_tenant_uidx').on(table.runId, table.tenantId),
    index('scheduler_run_tenants_tenant_run_idx').on(table.tenantId, table.runId),
  ],
);

export const campaigns = pgTable(
  'campaigns',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subject: text('subject').notNull(),
    bodyHtml: text('body_html').notNull(),
    bodySource: text('body_source').notNull(),
    bodyText: text('body_text'),
    replyTo: text('reply_to'),
    layoutId: text('layout_id').references(() => emailLayouts.id, { onDelete: 'set null' }),
    consentDefinitionId: text('consent_definition_id').notNull().references(() => consentDefinitions.id, { onDelete: 'restrict' }),
    audienceVersion: integer('audience_version').notNull().default(1),
    audience: jsonb('audience').$type<Campaign['audience']>(),
    audienceSnapshotId: text('audience_snapshot_id'),
    snapshotMaxContactId: text('snapshot_max_contact_id'),
    cursorContactId: text('cursor_contact_id'),
    candidateCount: integer('candidate_count').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    audienceFilter: jsonb('audience_filter').$type<Campaign['audienceFilter']>(),
    status: text('status', { enum: ['draft', 'scheduled', 'running', 'paused', 'cancelled', 'finished'] }).notNull(),
    sendAt: timestamp('send_at', { withTimezone: true, mode: 'string' }),
    snapshotMaxMemberId: text('snapshot_max_member_id'),
    cursorMemberId: text('cursor_member_id'),
    toSend: integer('to_send').notNull().default(0),
    sent: integer('sent').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'string' }),
    lockedBy: text('locked_by'),
    errorCount: integer('error_count').notNull().default(0),
    pausedReason: text('paused_reason'),
    audienceNameSnapshot: text('audience_name_snapshot'),
    consentLabelSnapshot: text('consent_label_snapshot'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    uniqueIndex('campaigns_tenant_id_uidx').on(table.tenantId, table.id),
    index('campaigns_tenant_status_send_at_idx').on(table.tenantId, table.status, table.sendAt),
    index('campaigns_lease_idx').on(table.status, table.lockedUntil),
  ],
);

export const campaignSends = pgTable(
  'campaign_sends',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').references(() => schedulerRuns.id, { onDelete: 'set null' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    source: text('source', { enum: ['broadcast', 'api'] }).notNull(),
    memberId: text('member_id'),
    contactId: text('contact_id'),
    audienceSnapshotId: text('audience_snapshot_id'),
    email: text('email').notNull(),
    subject: text('subject').notNull(),
    consentRowId: text('consent_row_id').references(() => marketingConsents.id, { onDelete: 'set null' }),
    unsubscribeTokenId: text('unsubscribe_token_id'),
    status: text('status', { enum: ['pending', 'sending', 'sent', 'failed', 'skipped'] }).notNull(),
    skipReason: text('skip_reason', { enum: ['suppressed', 'unsubscribed', 'not_consented', 'pending_confirmation', 'contact_archived', 'contact_address_changed'] }),
    sesMessageId: text('ses_message_id'),
    deliveryStatus: text('delivery_status', { enum: ['delivered', 'bounced', 'complained'] }),
    deliveryOccurredAt: timestamp('delivery_occurred_at', { withTimezone: true, mode: 'string' }),
    idempotencySource: text('idempotency_source'),
    renderedBodyPurgedAt: timestamp('rendered_body_purged_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
    ownerMemberId: text('owner_member_id'),
    ownerContactId: text('owner_contact_id'),
    ownerRecordedAt: timestamp('owner_recorded_at', { withTimezone: true, mode: 'string' }),
    redactedAt: timestamp('redacted_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    foreignKey({
      name: 'campaign_sends_tenant_owner_member_fk',
      columns: [table.tenantId, table.ownerMemberId],
      foreignColumns: [members.tenantId, members.id],
    }),
    index('campaign_sends_tenant_owner_member_created_id_idx')
      .on(table.tenantId, table.ownerMemberId, table.createdAt, table.id)
      .where(sql`${table.ownerMemberId} is not null`),
    foreignKey({
      name: 'campaign_sends_tenant_owner_contact_fk',
      columns: [table.tenantId, table.ownerContactId],
      foreignColumns: [marketingContacts.tenantId, marketingContacts.id],
    }),
    index('campaign_sends_tenant_owner_contact_created_id_idx')
      .on(table.tenantId, table.ownerContactId, table.createdAt, table.id)
      .where(sql`${table.ownerContactId} is not null`),
    foreignKey({ name: 'campaign_sends_tenant_contact_fk', columns: [table.tenantId, table.contactId], foreignColumns: [marketingContacts.tenantId, marketingContacts.id] }),
    foreignKey({ name: 'campaign_sends_tenant_snapshot_fk', columns: [table.tenantId, table.audienceSnapshotId], foreignColumns: [marketingCampaignAudienceSnapshots.tenantId, marketingCampaignAudienceSnapshots.id] }),
    index('campaign_sends_contact_journal_idx').on(table.tenantId, table.contactId, table.createdAt, table.id),
    uniqueIndex('campaign_sends_contact_uidx').on(table.tenantId, table.campaignId, table.contactId).where(sql`${table.contactId} is not null and ${table.source} = 'broadcast'`),
    foreignKey({
      name: 'campaign_sends_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('set null'),
    index('campaign_sends_consent_row_id_idx').on(table.consentRowId),
    index('campaign_sends_tenant_campaign_status_idx').on(table.tenantId, table.campaignId, table.status),
    index('campaign_sends_tenant_created_id_idx').on(table.tenantId, table.createdAt, table.id),
    index('campaign_sends_tenant_email_created_id_idx').on(table.tenantId, table.email, table.createdAt, table.id),
    index('campaign_sends_tenant_run_created_id_idx').on(table.tenantId, table.runId, table.createdAt, table.id),
    index('campaign_sends_run_id_idx').on(table.runId),
    index('campaign_sends_tenant_sent_at_idx').on(table.tenantId, table.sentAt),
    uniqueIndex('campaign_sends_ses_message_id_uidx')
      .on(table.sesMessageId)
      .where(sql`${table.sesMessageId} is not null`),
    uniqueIndex('campaign_sends_tenant_campaign_email_uidx')
      .on(table.tenantId, table.campaignId, table.email)
      .where(sql`${table.campaignId} is not null and ${table.source} = 'broadcast'`),
  ],
);

export const suppressions = pgTable(
  'suppressions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email'),
    emailHmac: text('email_hmac').notNull(),
    reason: text('reason', { enum: ['hard_bounce', 'complaint', 'manual', 'unsubscribe_global', 'erasure'] }).notNull(),
    sourceRef: text('source_ref'),
    meta: jsonb('meta'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    liftedAt: timestamp('lifted_at', { withTimezone: true, mode: 'string' }),
    liftedBy: text('lifted_by'),
  },
  (table) => [
    uniqueIndex('suppressions_tenant_email_hmac_active_uidx')
      .on(table.tenantId, table.emailHmac)
      .where(sql`${table.liftedAt} is null`),
  ],
);

export const unsubscribeTokens = pgTable(
  'unsubscribe_tokens',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    email: text('email').notNull(),
    memberId: text('member_id'),
    campaignSendId: text('campaign_send_id').references(() => campaignSends.id, { onDelete: 'set null' }),
    scope: text('scope').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    foreignKey({
      name: 'unsubscribe_tokens_tenant_member_fk',
      columns: [table.tenantId, table.memberId],
      foreignColumns: [members.tenantId, members.id],
    }).onDelete('set null'),
    uniqueIndex('unsubscribe_tokens_token_uidx').on(table.token),
  ],
);

export const consentConfirmationTokens = pgTable(
  'consent_confirmation_tokens',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    marketingConsentRowId: text('marketing_consent_row_id').notNull().references(() => marketingConsents.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    uniqueIndex('consent_confirmation_tokens_token_uidx').on(table.token),
    index('consent_confirmation_tokens_expiry_idx').on(table.expiresAt),
  ],
);

export const tenantSesSettings = pgTable(
  'tenant_ses_settings',
  {
    tenantId: text('tenant_id').primaryKey().references(() => tenants.id, { onDelete: 'cascade' }),
    fromAddress: text('from_address').notNull(),
    replyTo: text('reply_to'),
    fromName: text('from_name').notNull(),
    identity: text('identity').notNull(),
    identityVerifiedAt: timestamp('identity_verified_at', { withTimezone: true, mode: 'string' }),
    identityCheckedAt: timestamp('identity_checked_at', { withTimezone: true, mode: 'string' }),
    identityCheckError: text('identity_check_error'),
    configurationSet: text('configuration_set'),
    snsTopicArn: text('sns_topic_arn'),
    snsSubscriptionEndpoint: text('sns_subscription_endpoint'),
    snsSubscriptionConfirmedAt: timestamp('sns_subscription_confirmed_at', { withTimezone: true, mode: 'string' }),
    trackingEnabled: boolean('tracking_enabled').notNull().default(false),
    autoPauseOnCritical: boolean('auto_pause_on_critical').notNull().default(false),
    webhookToken: text('webhook_token').notNull(),
    quotaRatePerSec: doublePrecision('quota_rate_per_sec').notNull().default(0),
    quotaDaily: integer('quota_daily').notNull().default(0),
    quotaSentLast24Hours: integer('quota_sent_last_24_hours').notNull().default(0),
    quotaRefreshedAt: timestamp('quota_refreshed_at', { withTimezone: true, mode: 'string' }),
    inSandbox: boolean('in_sandbox').notNull().default(true),
    webhookVerifiedAt: timestamp('webhook_verified_at', { withTimezone: true, mode: 'string' }),
    footerLegalName: text('footer_legal_name').notNull().default(''),
    footerAddress: text('footer_address').notNull().default(''),
    broadcastsEnabled: boolean('broadcasts_enabled').notNull().default(false),
    reputationAlertStatus: text('reputation_alert_status', {
      enum: ['insufficient_data', 'ok', 'warn', 'critical'],
    }),
    reputationAlertedAt: timestamp('reputation_alerted_at', {
      withTimezone: true,
      mode: 'string',
    }),
    maintenanceAttempts: integer('maintenance_attempts').notNull().default(0),
    maintenanceRetryAt: timestamp('maintenance_retry_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [uniqueIndex('tenant_ses_settings_webhook_token_uidx').on(table.webhookToken)],
);

export const snsWebhookDeliveries = pgTable('sns_webhook_deliveries', {
  tenantId: text('tenant_id').primaryKey().references(() => tenants.id, { onDelete: 'cascade' }),
  receivedAt: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull(),
  messageType: text('message_type').notNull(),
  outcome: text('outcome', {
    enum: ['verified', 'signature_failed', 'unknown_token', 'confirm_failed', 'apply_failed', 'recorded'],
  }).notNull(),
  errorMessage: text('error_message'),
  sourceIp: text('source_ip'),
  userAgent: text('user_agent'),
});

export const marketingThrottleBuckets = pgTable(
  'marketing_throttle_buckets',
  {
    tenantId: text('tenant_id').primaryKey().references(() => tenants.id, { onDelete: 'cascade' }),
    tokens: doublePrecision('tokens').notNull(),
    lastRefillAt: timestamp('last_refill_at', { withTimezone: true, mode: 'string' }).notNull(),
    quotaSnapshotAt: timestamp('quota_snapshot_at', { withTimezone: true, mode: 'string' }).notNull(),
    reservedSinceSnapshot: integer('reserved_since_snapshot').notNull(),
  },
);

export const marketingIdempotencyKeys = pgTable(
  'marketing_idempotency_keys',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    requestMethod: text('request_method').notNull(),
    requestPath: text('request_path').notNull(),
    requestHash: text('request_hash').notNull(),
    resourceId: text('resource_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'string' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    uniqueIndex('marketing_idempotency_keys_tenant_key_uidx').on(table.tenantId, table.key),
    index('marketing_idempotency_keys_expiry_idx').on(table.expiresAt),
  ],
);

export const apiKeyRateLimitBuckets = pgTable(
  'api_key_rate_limit_buckets',
  {
    apiKeyId: text('api_key_id').notNull().references(() => tenantApiKeys.id, { onDelete: 'cascade' }),
    period: text('period', { enum: ['minute', 'hour', 'day', 'import-validate-records'] }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true, mode: 'string' }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [primaryKey({ columns: [table.apiKeyId, table.period] })],
);

export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true, mode: 'string' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.key] }),
    index('rate_limit_buckets_expiry_idx').on(table.expiresAt),
  ],
);

export const impersonationSessions = pgTable(
  'impersonation_sessions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id').notNull(),
    actorSessionId: text('actor_session_id').notNull(),
    subjectMemberId: text('subject_member_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    reason: text('reason'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    endedAt: text('ended_at'),
  },
  (table) => [
    index('impersonation_sessions_open_actor_session_idx')
      .on(table.tenantId, table.actorSessionId)
      .where(sql`${table.endedAt} is null`),
    index('impersonation_sessions_open_expiry_idx')
      .on(table.expiresAt)
      .where(sql`${table.endedAt} is null`),
  ],
);

export const tenantAuditEvents = pgTable(
  'tenant_audit_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: [
        'impersonation_started',
        'impersonation_ended',
        'content_version_restored',
        'redirect_created',
        'redirect_updated',
        'redirect_deleted',
        'post_purged',
        'tenant_provisioned',
        'member.created',
        'team.admin_added',
        'team.admin_invited',
        'team.admin_activated',
        'team.invitation_revoked',
        'team.admin_removed',
        'organization.linked',
        'organization.unlinked',
        'config_source.changed',
        'member.email_changed',
        'member.access_transferred',
      ],
    }).notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorEmail: text('actor_email').notNull(),
    subjectMemberId: text('subject_member_id'),
    relatedMemberId: text('related_member_id'),
    reason: text('reason'),
    at: text('at').notNull(),
  },
  (table) => [index('tenant_audit_events_tenant_at_idx').on(table.tenantId, table.at)],
);

export const platformAuditEvents = pgTable(
  'platform_audit_events',
  {
    id: text('id').primaryKey(),
    action: text('action', { enum: PLATFORM_AUDIT_ACTIONS }).notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorEmail: text('actor_email').notNull(),
    environment: text('environment').notNull(),
    status: text('status', { enum: ['succeeded', 'failed'] }).notNull(),
    detail: text('detail'),
    durationMs: integer('duration_ms').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [index('platform_audit_events_created_idx').on(table.createdAt, table.id)],
);

export const marketingContacts = pgTable('marketing_contacts', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').notNull(), emailHmac: text('email_hmac').notNull(),
  displayName: text('display_name'), firstName: text('first_name'), lastName: text('last_name'),
  source: text('source').notNull().default('import'), tags: jsonb('tags').$type<string[]>().notNull().default([]),
  memberId: text('member_id'), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), archivedAt: text('archived_at'),
}, (t) => [
  uniqueIndex('marketing_contacts_tenant_id_uidx').on(t.tenantId, t.id),
  uniqueIndex('marketing_contacts_tenant_email_uidx').on(t.tenantId, t.email),
  uniqueIndex('marketing_contacts_tenant_hmac_uidx').on(t.tenantId, t.emailHmac),
  uniqueIndex('marketing_contacts_tenant_member_uidx').on(t.tenantId, t.memberId).where(sql`${t.memberId} IS NOT NULL`),
  foreignKey({ columns: [t.tenantId, t.memberId], foreignColumns: [members.tenantId, members.id] }),
  index('marketing_contacts_page_idx').on(t.tenantId, t.archivedAt, t.id),
  index('marketing_contacts_tags_idx').using('gin', t.tags),
  check('marketing_contacts_normalized_email_check', sql`${t.email} = lower(btrim(${t.email}))`),
  check('marketing_contacts_names_check', sql`length(${t.displayName}) <= 200 AND length(${t.firstName}) <= 200 AND length(${t.lastName}) <= 200 AND length(${t.source}) BETWEEN 1 AND 120`),
  check('marketing_contacts_tags_check', sql`jsonb_typeof(${t.tags}) = 'array' AND jsonb_array_length(${t.tags}) <= 50`),
]);

export const marketingLists = pgTable('marketing_lists', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  key: text('key').notNull(), name: text('name').notNull(), kind: text('kind', { enum: ['static', 'dynamic'] }).notNull(),
  rule: jsonb('rule').$type<MarketingListRule>(), revision: integer('revision').notNull(),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), archivedAt: text('archived_at'),
}, (t) => [
  uniqueIndex('marketing_lists_tenant_id_uidx').on(t.tenantId, t.id), uniqueIndex('marketing_lists_tenant_key_uidx').on(t.tenantId, t.key),
  check('marketing_lists_rule_check', sql`(${t.kind} = 'static' AND ${t.rule} IS NULL) OR (${t.kind} = 'dynamic' AND ${t.rule} IS NOT NULL AND ${t.rule}->>'kind' IN ('tag', 'product_grant', 'consent_definition'))`),
]);

export const marketingContactImports = pgTable('marketing_contact_imports', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  rawCsv: text('raw_csv'),
  kind: text('kind', { enum: ['contacts', 'suppressions'] }).notNull(), fileName: text('file_name').notNull(), fileSha256: text('file_sha256'),
  datasetVersion: text('dataset_version').notNull(), mapping: jsonb('mapping').$type<MarketingImportCreateInput['mapping']>().notNull(), delimiter: text('delimiter', { enum: [',', ';'] }),
  defaults: jsonb('defaults').$type<MarketingImportCreateInput['defaults']>().notNull(), contentHash: text('content_hash').notNull(), requestHash: text('request_hash').notNull(), idempotencyKey: text('idempotency_key').notNull(),
  rowCount: integer('row_count').notNull(), consentDefinitionId: text('consent_definition_id'), definitionVersion: integer('definition_version'), definitionHash: text('definition_hash'), validationHash: text('validation_hash'),
  attestationVersion: text('attestation_version'), attestationText: text('attestation_text'), attestationLocale: text('attestation_locale'), attestationNote: text('attestation_note'),
  attestedBy: jsonb('attested_by').$type<ImportActor>(), attestedAt: text('attested_at'), invalidRows: text('invalid_rows', { enum: ['reject_batch', 'skip_invalid'] }).notNull(),
  status: text('status', { enum: ['draft', 'preview_queued', 'previewing', 'ready', 'queued', 'processing', 'completed', 'completed_with_errors', 'failed', 'cancelled'] }).notNull(),
  resultCounts: jsonb('result_counts').$type<MarketingImportCounts>().notNull(),
  lockedBy: text('locked_by'), lockedUntil: text('locked_until'), attempts: integer('attempts').notNull(), nextAttemptAt: text('next_attempt_at').notNull(), lastError: text('last_error'),
  createdAt: text('created_at').notNull(), startedAt: text('started_at'), finishedAt: text('finished_at'), stagedDataPurgedAt: text('staged_data_purged_at'),
}, (t) => [
  uniqueIndex('marketing_contact_imports_tenant_id_uidx').on(t.tenantId, t.id), uniqueIndex('marketing_contact_imports_idempotency_uidx').on(t.tenantId, t.idempotencyKey),
  index('marketing_contact_imports_work_idx').on(t.status, t.nextAttemptAt),
  check('marketing_contact_imports_row_count_check', sql`${t.rowCount} BETWEEN 1 AND 10000`),
]);

export const marketingListMemberships = pgTable('marketing_list_memberships', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), listId: text('list_id').notNull(), contactId: text('contact_id').notNull(),
  createdAt: text('created_at').notNull(), removedAt: text('removed_at'), importId: text('import_id'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.listId, t.contactId] }),
  foreignKey({ columns: [t.tenantId, t.listId], foreignColumns: [marketingLists.tenantId, marketingLists.id], name: 'marketing_membership_list_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.contactId], foreignColumns: [marketingContacts.tenantId, marketingContacts.id], name: 'marketing_membership_contact_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.importId], foreignColumns: [marketingContactImports.tenantId, marketingContactImports.id], name: 'marketing_membership_import_fk' }),
  index('marketing_memberships_list_idx').on(t.tenantId, t.listId, t.removedAt, t.contactId),
  index('marketing_memberships_contact_idx').on(t.tenantId, t.contactId, t.removedAt, t.listId),
]);

export const marketingContactImportRows = pgTable('marketing_contact_import_rows', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), importId: text('import_id').notNull(), rowNumber: integer('row_number').notNull(),
  rowHash: text('row_hash').notNull(), normalizedEmailHmac: text('normalized_email_hmac'), stagedPayload: jsonb('staged_payload').$type<Record<string, unknown>>(), normalizedPayload: jsonb('normalized_payload').$type<MarketingImportRow>(),
  status: text('status', { enum: ['staged', 'checking', 'valid', 'invalid', 'duplicate', 'processed'] }).notNull(), duplicateOf: integer('duplicate_of'),
  contactId: text('contact_id'), consentRowId: text('consent_row_id'), suppressionId: text('suppression_id'), outcome: text('outcome'),
  errors: jsonb('errors').$type<string[]>().notNull(), warnings: jsonb('warnings').$type<string[]>().notNull(), counts: jsonb('counts').$type<MarketingImportCounts>().notNull(), processedAt: text('processed_at'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.importId, t.rowNumber] }),
  index('marketing_import_rows_pending_idx').on(t.tenantId, t.importId, t.rowNumber).where(sql`${t.processedAt} IS NULL`),
  foreignKey({ columns: [t.tenantId, t.importId], foreignColumns: [marketingContactImports.tenantId, marketingContactImports.id], name: 'marketing_import_row_batch_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.tenantId, t.contactId], foreignColumns: [marketingContacts.tenantId, marketingContacts.id], name: 'marketing_import_row_contact_fk' }),
]);

export const marketingDirectoryEvents = pgTable('marketing_directory_events', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  subjectKind: text('subject_kind').notNull(), subjectId: text('subject_id').notNull(), sequence: integer('sequence').notNull(), type: text('type').notNull(),
  actor: text('actor').notNull(), importId: text('import_id'), payload: jsonb('payload').$type<Record<string, unknown>>().notNull(), occurredAt: text('occurred_at').notNull(), createdAt: text('created_at').notNull(),
}, (t) => [uniqueIndex('marketing_directory_events_sequence_uidx').on(t.tenantId, t.subjectKind, t.subjectId, t.sequence)]);

export const marketingMemberSyncJobs = pgTable('marketing_member_sync_jobs', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), memberId: text('member_id').notNull(), revision: integer('revision').notNull(),
  status: text('status', { enum: ['pending', 'completed'] }).notNull(), attempts: integer('attempts').notNull(), nextAttemptAt: text('next_attempt_at').notNull(),
  lockedBy: text('locked_by'), lockedUntil: text('locked_until'), lastError: text('last_error'), updatedAt: text('updated_at').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.memberId] }),
  foreignKey({ columns: [t.tenantId, t.memberId], foreignColumns: [members.tenantId, members.id], name: 'marketing_member_sync_member_fk' }).onDelete('cascade'),
  index('marketing_member_sync_work_idx').on(t.status, t.nextAttemptAt),
]);

export const marketingOutbox = pgTable('marketing_outbox', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  campaignSendId: text('campaign_send_id').notNull().references(() => campaignSends.id, { onDelete: 'cascade' }),
  payload: jsonb('payload').$type<MarketingOutboxPayload>(),
  payloadPurgedAt: timestamp('payload_purged_at', { withTimezone: true, mode: 'string' }),
  status: text('status', { enum: ['pending', 'dispatching', 'retry', 'sent', 'skipped', 'failed', 'uncertain'] }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
  lockedBy: text('locked_by'), lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'string' }),
  claimVersion: integer('claim_version').notNull().default(0),
  sesMessageId: text('ses_message_id'), lastError: text('last_error'),
  uncertainAt: timestamp('uncertain_at', { withTimezone: true, mode: 'string' }),
  uncertainCause: text('uncertain_cause'),
  transientFailures: integer('transient_failures').notNull().default(0),
  resolution: text('resolution', { enum: ['expired', 'operator_not_sent', 'operator_retry', 'feedback'] }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
  resolvedBy: text('resolved_by'),
  operatorRetries: integer('operator_retries').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  uniqueIndex('marketing_outbox_send_uidx').on(table.tenantId, table.campaignSendId),
  index('marketing_outbox_worker_idx').on(table.tenantId, table.status, table.nextAttemptAt, table.lockedUntil),
  index('marketing_outbox_uncertain_idx').on(table.tenantId, table.uncertainAt).where(sql`${table.status} = 'uncertain'`),
  index('marketing_outbox_resolution_idx').on(table.tenantId, table.resolution).where(sql`${table.resolution} IS NOT NULL`),
]);

export const marketingSnsInbox = pgTable('marketing_sns_inbox', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  topicArn: text('topic_arn').notNull(), snsMessageId: text('sns_message_id').notNull(),
  messageType: text('message_type', { enum: ['Notification', 'SubscriptionConfirmation'] }).notNull(),
  rawBody: text('raw_body'), bodySha256: text('body_sha256').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'string' }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull(),
  status: text('status', { enum: ['pending', 'processing', 'retry', 'processed', 'ignored', 'dead_letter'] }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
  lockedBy: text('locked_by'), lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'string' }),
  claimVersion: integer('claim_version').notNull().default(0),
  processedAt: timestamp('processed_at', { withTimezone: true, mode: 'string' }),
  lastError: text('last_error'), ignoreReason: text('ignore_reason'),
}, (table) => [
  uniqueIndex('marketing_sns_inbox_receipt_uidx').on(table.tenantId, table.topicArn, table.snsMessageId),
  index('marketing_sns_inbox_worker_idx').on(table.tenantId, table.status, table.nextAttemptAt, table.lockedUntil),
]);

export const marketingSnsInboxEvents = pgTable('marketing_sns_inbox_events', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  inboxId: text('inbox_id').notNull().references(() => marketingSnsInbox.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), actor: text('actor'),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [index('marketing_sns_inbox_events_tenant_idx').on(table.tenantId, table.inboxId)]);

export const marketingCampaignAudienceSnapshots = pgTable('marketing_campaign_audience_snapshots', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(), campaignId: text('campaign_id').notNull(), revision: integer('revision').notNull(),
  audienceJson: jsonb('audience_json').$type<MarketingAudienceSnapshot['audienceJson']>().notNull(),
  listRevisionSnapshots: jsonb('list_revision_snapshots').$type<MarketingAudienceSnapshot['listRevisionSnapshots']>().notNull(),
  consentDefinitionId: text('consent_definition_id').notNull(), definitionVersion: integer('definition_version').notNull(),
  candidateCount: integer('candidate_count').notNull(), eligibleCount: integer('eligible_count').notNull(),
  skippedCounts: jsonb('skipped_counts').$type<MarketingAudienceSnapshot['skippedCounts']>().notNull(),
  maxContactId: text('max_contact_id'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  uniqueIndex('marketing_audience_snapshots_tenant_id_uidx').on(table.tenantId, table.id),
  uniqueIndex('marketing_audience_snapshots_revision_uidx').on(table.tenantId, table.campaignId, table.revision),
  foreignKey({ columns: [table.tenantId, table.campaignId], foreignColumns: [campaigns.tenantId, campaigns.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.consentDefinitionId], foreignColumns: [consentDefinitions.tenantId, consentDefinitions.id] }),
]);
export const marketingCampaignAudienceContacts = pgTable('marketing_campaign_audience_contacts', {
  tenantId: text('tenant_id').notNull(), snapshotId: text('snapshot_id').notNull(), contactId: text('contact_id').notNull(),
  email: text('email').notNull(), emailHmac: text('email_hmac').notNull(), memberIdSnapshot: text('member_id_snapshot'),
  displayNameSnapshot: text('display_name_snapshot'), firstNameSnapshot: text('first_name_snapshot'), consentRowId: text('consent_row_id'),
  eligibilityAtSnapshot: boolean('eligibility_at_snapshot').notNull(), skipReason: text('skip_reason'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.snapshotId, table.contactId] }),
  uniqueIndex('marketing_audience_contacts_email_uidx').on(table.tenantId, table.snapshotId, table.email),
  foreignKey({ columns: [table.tenantId, table.snapshotId], foreignColumns: [marketingCampaignAudienceSnapshots.tenantId, marketingCampaignAudienceSnapshots.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.tenantId, table.contactId], foreignColumns: [marketingContacts.tenantId, marketingContacts.id] }),
]);

export const marketingSignupForms = pgTable('marketing_signup_forms', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  consentVersion: jsonb('consent_version').$type<ConsentDefinitionVersion>().notNull(),
  slug: text('slug').notNull(), name: text('name').notNull(), consentDefinitionId: text('consent_definition_id').notNull(),
  listId: text('list_id'), tags: jsonb('tags').$type<string[]>().notNull(), collectName: boolean('collect_name').notNull(),
  successText: jsonb('success_text').$type<{ en: string; pl: string }>().notNull(), redirectUrl: text('redirect_url'),
  allowedOrigins: jsonb('allowed_origins').$type<string[]>().notNull(), status: text('status', { enum: ['active', 'archived'] }).notNull(),
  token: text('token').notNull(), revision: integer('revision').notNull(), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, (t) => [
  uniqueIndex('marketing_signup_forms_tenant_slug_uidx').on(t.tenantId, t.slug),
  uniqueIndex('marketing_signup_forms_tenant_id_uidx').on(t.tenantId, t.id),
  uniqueIndex('marketing_signup_forms_tenant_token_uidx').on(t.tenantId, t.token),
  foreignKey({ columns: [t.tenantId, t.consentDefinitionId], foreignColumns: [consentDefinitions.tenantId, consentDefinitions.id], name: 'marketing_signup_form_definition_fk' }).onDelete('restrict'),
  foreignKey({ columns: [t.tenantId, t.listId], foreignColumns: [marketingLists.tenantId, marketingLists.id], name: 'marketing_signup_form_list_fk' }).onDelete('restrict'),
]);
export const marketingSignupSubmissions = pgTable('marketing_signup_submissions', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  formId: text('form_id').notNull(), consentId: text('consent_id').references(() => marketingConsents.id, { onDelete: 'set null' }), confirmedAt: text('confirmed_at'), doubleOptIn: boolean('double_opt_in').notNull(), occurredAt: text('occurred_at').notNull(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.formId], foreignColumns: [marketingSignupForms.tenantId, marketingSignupForms.id], name: 'marketing_signup_submission_form_fk' }).onDelete('cascade'),
  index('marketing_signup_submissions_counts_idx').on(t.tenantId, t.formId, t.occurredAt),
]);

export const downloadCopies = pgTable('download_copies', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  copyIdentifier: text('copy_identifier').notNull(),
  memberId: text('member_id').notNull(),
  orderId: text('order_id'),
  productId: text('product_id').notNull(),
  assetId: text('asset_id').notNull(),
  lineageId: text('lineage_id').notNull(),
  versionNumber: integer('version_number').notNull(),
  fileName: text('file_name').notNull(),
  personalised: boolean('personalised').notNull(),
  contentHash: text('content_hash'),
  bytes: integer('bytes'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('download_copies_tenant_identifier_uidx').on(table.tenantId, table.copyIdentifier),
  index('download_copies_tenant_member_idx').on(table.tenantId, table.memberId),
  index('download_copies_tenant_order_idx').on(table.tenantId, table.orderId),
  index('download_copies_tenant_product_idx').on(table.tenantId, table.productId),
  check('download_copies_version_positive', sql`${table.versionNumber} > 0`),
]);
