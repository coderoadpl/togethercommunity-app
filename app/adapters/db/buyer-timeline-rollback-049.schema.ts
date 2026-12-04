import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import type { BillingData, OrderAttribution, OrderLine, OrderShipment, OrderShipping } from '#core/domain/index.js';

import { coupons, productPrices, products, tenants } from './schema.js';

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
  },
  (table) => [
    index('email_outbox_dispatch_idx').on(table.status, table.nextAttemptAt),
    index('email_outbox_tenant_created_id_idx').on(table.tenantId, table.createdAt, table.id),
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
