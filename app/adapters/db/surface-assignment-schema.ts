import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { surfaceRoleSchema } from '#core/domain/surface-domain.js';

import { tenantDomains, tenants } from './app-schema.js';

export const surfaceAssignments = pgTable('surface_assignments', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  role: text('role', { enum: surfaceRoleSchema.options }).notNull(),
  domainId: text('domain_id').notNull().references(() => tenantDomains.id, { onDelete: 'cascade' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
  reachable: boolean('reachable'),
  reachabilityCheckedAt: timestamp('reachability_checked_at', { withTimezone: true, mode: 'string' }),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.role] }),
  check('surface_assignments_role_check', sql`${table.role} IN ('main', 'studio', 'member', 'storefront', 'checkout')`),
  index('surface_assignments_domain_idx').on(table.tenantId, table.domainId),
]);

export const surfaceAssignmentEvents = pgTable('surface_assignment_events', {
  id: text('id').primaryKey(),
  sequence: bigserial('sequence', { mode: 'number' }).notNull(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  role: text('role', { enum: surfaceRoleSchema.options }).notNull(),
  previousDomainId: text('previous_domain_id'),
  newDomainId: text('new_domain_id'),
  actorUserId: text('actor_user_id'),
  at: timestamp('at', { withTimezone: true, mode: 'string' }).notNull(),
}, (table) => [
  check('surface_assignment_events_role_check', sql`${table.role} IN ('main', 'studio', 'member', 'storefront', 'checkout')`),
  check('surface_assignment_events_change_check', sql`${table.previousDomainId} IS DISTINCT FROM ${table.newDomainId}`),
  index('surface_assignment_events_tenant_sequence_idx').on(table.tenantId, table.sequence),
]);
