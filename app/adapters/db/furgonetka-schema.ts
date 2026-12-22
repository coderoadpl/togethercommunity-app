import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { furgonetkaSlotSchema } from '#core/domain/furgonetka.js';
import { tenants } from './app-schema.js';
import { organizations } from './organization-schema.js';

const millis = (name: string) => bigint(name, { mode: 'number' });

export const furgonetkaSlots = pgTable('furgonetka_slots', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  slot: text('slot', { enum: furgonetkaSlotSchema.options }).notNull(),
  generation: text('generation').notNull(),
  attempt: text('attempt'),
  companyId: bigint('company_id', { mode: 'number' }),
  defaults: jsonb('defaults'),
  grant: jsonb('grant'),
  expiresAt: millis('expires_at'),
  refreshVersion: integer('refresh_version').notNull().default(0),
  refreshClaimUntil: millis('refresh_claim_until'),
  reconnectRequired: boolean('reconnect_required').notNull().default(false),
  map: jsonb('map'),
  webhookNonce: text('webhook_nonce'),
  webhookHash: text('webhook_hash'),
  webhookGeneration: text('webhook_generation'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.slot] }),
  uniqueIndex('furgonetka_slots_webhook_hash_uidx').on(t.webhookHash).where(sql`${t.webhookHash} IS NOT NULL`),
  check('furgonetka_slots_slot_check', sql`${t.slot} IN ('sandbox', 'production')`),
]);

export const furgonetkaOAuthStates = pgTable('furgonetka_oauth_states', {
  tenantId: text('tenant_id').notNull(),
  slot: text('slot', { enum: furgonetkaSlotSchema.options }).notNull(),
  hash: text('hash').notNull(),
  sessionId: text('session_id').notNull(),
  actorId: text('actor_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  generation: text('generation').notNull(),
  replaceCompany: boolean('replace_company').notNull(),
  expiresAt: millis('expires_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.slot] }),
  foreignKey({ columns: [t.tenantId, t.slot], foreignColumns: [furgonetkaSlots.tenantId, furgonetkaSlots.slot], name: 'furgonetka_oauth_states_slot_fk' }).onDelete('cascade'),
  uniqueIndex('furgonetka_oauth_states_tenant_hash_uidx').on(t.tenantId, t.hash),
]);

export const organizationFurgonetkaSlots = pgTable('organization_furgonetka_slots', {
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  slot: text('slot', { enum: furgonetkaSlotSchema.options }).notNull(),
  generation: text('generation').notNull(),
  attempt: text('attempt'),
  companyId: bigint('company_id', { mode: 'number' }),
  defaults: jsonb('defaults'),
  grant: jsonb('grant'),
  expiresAt: millis('expires_at'),
  refreshVersion: integer('refresh_version').notNull().default(0),
  refreshClaimUntil: millis('refresh_claim_until'),
  reconnectRequired: boolean('reconnect_required').notNull().default(false),
  webhookNonce: text('webhook_nonce'),
  webhookHash: text('webhook_hash'),
  webhookGeneration: text('webhook_generation'),
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.slot] }),
  uniqueIndex('organization_furgonetka_slots_webhook_hash_uidx').on(t.webhookHash).where(sql`${t.webhookHash} IS NOT NULL`),
  check('organization_furgonetka_slots_slot_check', sql`${t.slot} IN ('sandbox', 'production')`),
]);

export const organizationFurgonetkaOAuthStates = pgTable('organization_furgonetka_oauth_states', {
  organizationId: text('organization_id').notNull(),
  slot: text('slot', { enum: furgonetkaSlotSchema.options }).notNull(),
  hash: text('hash').notNull(),
  sessionId: text('session_id').notNull(),
  actorId: text('actor_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  generation: text('generation').notNull(),
  replaceCompany: boolean('replace_company').notNull(),
  expiresAt: millis('expires_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.slot] }),
  foreignKey({
    columns: [t.organizationId, t.slot],
    foreignColumns: [organizationFurgonetkaSlots.organizationId, organizationFurgonetkaSlots.slot],
    name: 'organization_furgonetka_oauth_states_slot_fk',
  }).onDelete('cascade'),
  uniqueIndex('organization_furgonetka_oauth_states_org_hash_uidx').on(t.organizationId, t.hash),
]);
