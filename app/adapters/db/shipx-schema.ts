import { sql } from 'drizzle-orm';
import { bigserial, check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { shipmentProviderSchema, type FurgonetkaChargeIntent, type FurgonetkaConsentIntent, type FurgonetkaStageIntent } from '#core/domain/furgonetka-fulfilment.js';
import { SHIPX_SHIPMENT_EVENT_TYPES } from '#core/domain/index.js';
import { tenants } from './app-schema.js';

export const orderShipments = pgTable('order_shipments', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  orderId: text('order_id').notNull(),
  provider: text('provider', { enum: shipmentProviderSchema.options }).notNull(),
  environment: text('environment', { enum: ['sandbox', 'production'] }).notNull(),
  organizationId: text('organization_id').notNull(),
  providerShipmentId: text('provider_shipment_id'),
  status: text('status').notNull(),
  trackingNumber: text('tracking_number'),
  createAttemptedAt: timestamp('create_attempted_at', { withTimezone: true, mode: 'string' }),
  operationToken: text('operation_token'),
  operationStartedAt: timestamp('operation_started_at', { withTimezone: true, mode: 'string' }),
  furgonetkaStage: jsonb('furgonetka_stage').$type<FurgonetkaStageIntent>(),
  furgonetkaCharge: jsonb('furgonetka_charge').$type<FurgonetkaChargeIntent>(),
  furgonetkaConsent: jsonb('furgonetka_consent').$type<FurgonetkaConsentIntent>(),
  trackingRefreshDueAt: timestamp('tracking_refresh_due_at', { withTimezone: true, mode: 'string' }),
  trackingObservedAt: timestamp('tracking_observed_at', { withTimezone: true, mode: 'string' }),
  boughtAt: timestamp('bought_at', { withTimezone: true, mode: 'string' }),
  labelFetchedAt: timestamp('label_fetched_at', { withTimezone: true, mode: 'string' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  uniqueIndex('order_shipments_tenant_order_uidx').on(table.tenantId, table.orderId),
  uniqueIndex('order_shipments_furgonetka_package_uidx').on(table.tenantId, table.environment, table.organizationId, table.providerShipmentId)
    .where(sql`${table.provider} = 'furgonetka' AND ${table.providerShipmentId} IS NOT NULL`),
  index('order_shipments_furgonetka_due_idx').on(table.trackingRefreshDueAt)
    .where(sql`${table.provider} = 'furgonetka' AND ${table.trackingRefreshDueAt} IS NOT NULL`),
  index('order_shipments_shipx_due_idx').on(table.trackingRefreshDueAt)
    .where(sql`${table.provider} = 'inpost_shipx' AND ${table.trackingRefreshDueAt} IS NOT NULL AND ${table.boughtAt} IS NOT NULL`),
  check('order_shipments_provider_check', sql`${table.provider} IN ('inpost_shipx', 'furgonetka')`),
  check('order_shipments_environment_check', sql`${table.environment} IN ('sandbox', 'production')`),
]);

export const orderShipmentTrackingEvents = pgTable('order_shipment_tracking_events', {
  id: text('id').primaryKey().default(sql`gen_random_uuid()::text`),
  sequence: bigserial('sequence', { mode: 'number' }).notNull(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  orderId: text('order_id').notNull(),
  environment: text('environment', { enum: ['sandbox', 'production'] }).notNull(),
  provider: text('provider', { enum: shipmentProviderSchema.options }).notNull(),
  providerShipmentId: text('provider_shipment_id'),
  providerEventId: text('provider_event_id').notNull(),
  rawStatus: text('raw_status').notNull(),
  status: text('status').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull(),
  details: jsonb('details').$type<Record<string, string | number | boolean | null>>().notNull().default({}),
}, (table) => [
  uniqueIndex('shipment_tracking_tenant_env_provider_event_uidx')
    .on(table.tenantId, table.environment, table.provider, table.providerEventId),
  index('order_shipment_tracking_events_tenant_order_occurred_idx').on(table.tenantId, table.orderId, table.occurredAt, table.sequence),
  check('order_shipment_tracking_events_environment_check', sql`${table.environment} IN ('sandbox', 'production')`),
  check('order_shipment_tracking_events_provider_check', sql`${table.provider} IN ('inpost_shipx', 'furgonetka')`),
]);

export const shipxTrackingWebhooks = pgTable('shipx_tracking_webhooks', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  environment: text('environment', { enum: ['sandbox', 'production'] }).notNull(),
  organizationId: text('organization_id').notNull(),
  nonce: text('nonce').notNull(),
  hash: text('hash').notNull(),
  generation: text('generation').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  uniqueIndex('shipx_tracking_webhooks_tenant_slot_uidx').on(table.tenantId, table.environment),
  uniqueIndex('shipx_tracking_webhooks_hash_uidx').on(table.hash),
]);

export const orderShipmentEvents = pgTable('order_shipment_events', {
  id: text('id').primaryKey().default(sql`gen_random_uuid()::text`),
  sequence: bigserial('sequence', { mode: 'number' }).notNull(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  orderId: text('order_id').notNull(),
  provider: text('provider', { enum: shipmentProviderSchema.options }).notNull(),
  providerShipmentId: text('provider_shipment_id'),
  type: text('type', { enum: [...SHIPX_SHIPMENT_EVENT_TYPES, 'charge_intended', 'regulations_intended', 'regulations_accepted'] }).notNull(),
  actorUserId: text('actor_user_id'),
  operationToken: text('operation_token'),
  details: jsonb('details').$type<Record<string, string | number | null>>(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  index('order_shipment_events_tenant_order_created_idx').on(table.tenantId, table.orderId, table.createdAt),
  check('order_shipment_events_provider_check', sql`${table.provider} IN ('inpost_shipx', 'furgonetka')`),
  check('order_shipment_events_type_check', sql`${table.type} IN ('attempt_claimed', 'attempt_marked', 'shipment_adopted', 'shipment_created', 'offer_bought', 'payment_failed', 'attempt_released', 'attempt_discarded', 'lease_taken_over', 'label_fetched', 'status_refreshed', 'operation_finished', 'charge_intended', 'regulations_intended', 'regulations_accepted')`),
]);
