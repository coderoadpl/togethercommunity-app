import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core';

import { marketingContacts, members, orders, tenants } from './app-schema.js';

export const buyerConversations = pgTable('buyer_conversations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  scope: text('scope', { enum: ['order', 'contact'] }).notNull(),
  orderId: text('order_id'),
  ownerMemberId: text('owner_member_id'),
  ownerContactId: text('owner_contact_id'),
  ownerEpoch: integer('owner_epoch').notNull(),
  replyToken: text('reply_token').notNull().unique('buyer_conversations_reply_token_key'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  lastEntryAt: timestamp('last_entry_at', { withTimezone: true, mode: 'string' }).notNull(),
  redactedAt: timestamp('redacted_at', { withTimezone: true, mode: 'string' }),
  redactionReason: text('redaction_reason', { enum: ['erasure', 'retention'] }),
}, (t) => [
  unique('buyer_conversations_tenant_id_unique').on(t.tenantId, t.id),
  foreignKey({ name: 'buyer_conversations_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [orders.tenantId, orders.id] }).onDelete('cascade'),
  foreignKey({ name: 'buyer_conversations_member_fk', columns: [t.tenantId, t.ownerMemberId], foreignColumns: [members.tenantId, members.id] }).onDelete('cascade'),
  foreignKey({ name: 'buyer_conversations_contact_fk', columns: [t.tenantId, t.ownerContactId], foreignColumns: [marketingContacts.tenantId, marketingContacts.id] }).onDelete('cascade'),
  check('buyer_conversations_epoch_check', sql`${t.ownerEpoch} >= 0`),
  check('buyer_conversations_scope_check', sql`${t.scope} in ('order', 'contact')`),
  check('buyer_conversations_shape_check', sql`(${t.scope} = 'order' and ${t.orderId} is not null and ${t.ownerMemberId} is not null and ${t.ownerContactId} is null and ${t.ownerEpoch} = 0) or (${t.scope} = 'contact' and ${t.orderId} is null and ${t.ownerContactId} is not null)`),
  check('buyer_conversations_redaction_check', sql`(${t.redactedAt} is null) = (${t.redactionReason} is null) and ${t.redactionReason} in ('erasure', 'retention')`),
  uniqueIndex('buyer_conversations_order_open_uidx').on(t.tenantId, t.orderId).where(sql`${t.scope} = 'order' and ${t.redactedAt} is null`),
  uniqueIndex('buyer_conversations_contact_open_uidx').on(t.tenantId, t.ownerContactId, t.ownerEpoch).where(sql`${t.scope} = 'contact' and ${t.redactedAt} is null`),
  index('buyer_conversations_order_idx').on(t.tenantId, t.orderId).where(sql`${t.orderId} is not null`),
  index('buyer_conversations_member_idx').on(t.tenantId, t.ownerMemberId).where(sql`${t.ownerMemberId} is not null`),
  index('buyer_conversations_contact_idx').on(t.tenantId, t.ownerContactId).where(sql`${t.ownerContactId} is not null`),
  index('buyer_conversations_retention_idx').on(t.lastEntryAt).where(sql`${t.redactedAt} is null`),
]);

export const buyerConversationEntries = pgTable('buyer_conversation_entries', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  conversationId: text('conversation_id').notNull(),
  kind: text('kind', { enum: ['email_out', 'email_in', 'sms_out', 'sms_in', 'note'] }).notNull(),
  direction: text('direction', { enum: ['outbound', 'inbound', 'internal'] }).notNull(),
  authorUserId: text('author_user_id'),
  authorEmail: text('author_email'),
  address: text('address'),
  subject: text('subject'),
  bodyText: text('body_text'),
  providerMessageId: text('provider_message_id'),
  messageIdHeader: text('message_id_header'),
  deliveryStatus: text('delivery_status', { enum: ['queued', 'sending', 'sent', 'failed', 'delivered', 'bounced', 'complained'] }),
  failureReason: text('failure_reason'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (t) => [
  unique('buyer_conversation_entries_tenant_id_unique').on(t.tenantId, t.id),
  foreignKey({ name: 'buyer_conversation_entries_conversation_fk', columns: [t.tenantId, t.conversationId], foreignColumns: [buyerConversations.tenantId, buyerConversations.id] }).onDelete('cascade'),
  check('buyer_conversation_entries_kind_check', sql`${t.kind} in ('email_out', 'email_in', 'sms_out', 'sms_in', 'note')`),
  check('buyer_conversation_entries_direction_check', sql`(${t.kind} in ('email_out', 'sms_out') and ${t.direction} = 'outbound') or (${t.kind} in ('email_in', 'sms_in') and ${t.direction} = 'inbound') or (${t.kind} = 'note' and ${t.direction} = 'internal')`),
  check('buyer_conversation_entries_delivery_check', sql`${t.deliveryStatus} in ('queued', 'sending', 'sent', 'failed', 'delivered', 'bounced', 'complained')`),
  index('buyer_conversation_entries_timeline_idx').on(t.tenantId, t.conversationId, t.createdAt, t.id),
  uniqueIndex('buyer_conversation_entries_provider_uidx').on(t.tenantId, t.providerMessageId).where(sql`${t.providerMessageId} is not null`),
  index('buyer_conversation_entries_header_idx').on(t.tenantId, t.messageIdHeader).where(sql`${t.messageIdHeader} is not null`),
]);

export const buyerConversationAttachments = pgTable('buyer_conversation_attachments', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  entryId: text('entry_id').notNull(),
  storageKey: text('storage_key').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  fileName: text('file_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (t) => [
  foreignKey({ name: 'buyer_conversation_attachments_entry_fk', columns: [t.tenantId, t.entryId], foreignColumns: [buyerConversationEntries.tenantId, buyerConversationEntries.id] }).onDelete('cascade'),
  check('buyer_conversation_attachments_size_check', sql`${t.sizeBytes} between 0 and 10485760`),
  index('buyer_conversation_attachments_entry_idx').on(t.tenantId, t.entryId),
]);
